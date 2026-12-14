import { importDshPackage } from "./src/dsh-deps.js";
import { registerRecentTitleProvider } from "./src/recent-title-provider.js";

const { default: z } = await importDshPackage("@deepseek-ai/schemastery");
const { extractTextContent } = await importDshPackage("@deepseek-ai/dsh-llm/message");
const { brandString } = await importDshPackage("@deepseek-ai/dsh-brand");
const { normalizeSessionTitle } = await importDshPackage("@deepseek-ai/dsh-session-title");
const {
  executeSessionTitleLlm,
  resolveSessionTitleLlmConfig,
} = await importDshPackage("@deepseek-ai/dsh-session-title-llm");

export const name = "fork-session-title-unpin";
export const inject = ["sessionTitle", "sessions", "agents", "llm"];

export const Config = z.object({
  maxRecentMessages: z.number().step(1).min(1).default(30),
  targetWords: z.number().step(1).min(1).default(5),
  targetCjkCharacters: z.number().step(1).min(1).default(10),
  maxInputBytes: z.number().step(1).min(1).default(65536),
  maxOutputTokens: z.number().step(1).min(1).default(4096),
  timeoutMs: z.number().step(1).min(1).default(60000),
  provider: z.string(),
  model: z.string(),
});

function isEligibleHumanMessage(event) {
  if (event.type !== "user/message" || event.data?.source?.kind !== "user") return false;
  const text = event.data.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  return text.length > 0;
}

function deriveIncreasedForkTitle(title) {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title);
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`;
  }
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title);
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`;
  }
  return `${title} (1)`;
}

function isAutoForkPinCandidate(session, currentTitle) {
  if (!session.header.isSeeded || session.header.origin === "subagent") return false;
  if (currentTitle?.source.kind !== "user") return false;

  const cut = session.inheritedEventCount;
  if (currentTitle.eventSeq < cut) return false;

  // Check if the user has already sent any new human messages after the fork cut.
  // If they manually renamed after chatting in the fork, only unpin when the user
  // title strictly precedes any own human messages AND matches the fork increment
  // of the inherited non-user title.
  let inheritedTitle = undefined;
  for (let seq = 0; seq < cut; seq++) {
    const ev = session.eventAt(seq);
    if (ev?.type === "session/title") inheritedTitle = ev.data;
  }

  // If the parent session was ALREADY manually renamed by the user before forking,
  // respect that intentional user pin.
  if (inheritedTitle === undefined || inheritedTitle.source?.kind === "user") return false;

  // Verify the child's user title at `currentTitle.eventSeq` matches the automatic
  // `increasedForkTitle(inheritedTitle.title)` (accounting for maxTitleBytes truncation)
  // and no other user renames happened after a child human message.
  const expected = deriveIncreasedForkTitle(inheritedTitle.title);
  if (!expected.startsWith(currentTitle.title) && currentTitle.title !== expected) {
    return false;
  }

  for (let seq = cut; seq < currentTitle.eventSeq; seq++) {
    const ev = session.eventAt(seq);
    if (ev !== undefined && isEligibleHumanMessage(ev)) return false;
  }

  return true;
}

export function apply(ctx, config) {
  registerRecentTitleProvider(ctx, config, {
    extractTextContent,
    brandString,
    normalizeSessionTitle,
    executeSessionTitleLlm,
    resolveSessionTitleLlmConfig,
  });

  // Pending unpin refresh per live session, waiting for its main request route
  const pendingSessions = new Map();
  const inFlight = new Set();
  let active = true;

  ctx.effect(() => async () => {
    active = false;
    for (const entry of pendingSessions.values()) {
      entry.controller.abort(new Error("fork-session-title-unpin disposed"));
    }
    pendingSessions.clear();
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }, "fork-session-title-unpin lifecycle");

  function triggerUnpinRefresh(session, throughSeq) {
    const state = pendingSessions.get(session);
    if (state === undefined || state.throughSeq !== throughSeq) return;
    pendingSessions.delete(session);

    const run = Promise.resolve().then(async () => {
      if (!active || state.controller.signal.aborted) return;
      if (ctx.sessions.get(session.id) !== session) return;
      const current = ctx.sessionTitle.get(session);
      if (!isAutoForkPinCandidate(session, current)) return;
      try {
        await ctx.sessionTitle.refresh(session, state.controller.signal);
      } catch (error) {
        if (state.controller.signal.aborted || !active) return;
        ctx.logger.warn(`session "${session.id}": fork title unpin refresh failed: ${String(error)}`);
      }
    });

    inFlight.add(run);
    const cleanup = () => inFlight.delete(run);
    run.then(cleanup, cleanup);
  }

  ctx.on("session/event", (session, event) => {
    if (!active) return;
    if (event.type === "user/message") {
      if (!isEligibleHumanMessage(event)) return;
      const current = ctx.sessionTitle.get(session);
      if (!isAutoForkPinCandidate(session, current)) return;

      const prev = pendingSessions.get(session);
      prev?.controller.abort(new Error("superseded by newer user message"));
      pendingSessions.set(session, {
        throughSeq: event.seq,
        controller: new AbortController(),
      });
      return;
    }

    if (event.type === "request/header") {
      const pending = pendingSessions.get(session);
      if (pending !== undefined && pending.throughSeq < event.seq) {
        triggerUnpinRefresh(session, pending.throughSeq);
      }
    }
  });

  ctx.on("llm/stream", (options, next) => {
    if (active && options.sessionId !== undefined && options.purpose === undefined) {
      const session = ctx.sessions.get(options.sessionId);
      const pending = session === undefined ? undefined : pendingSessions.get(session);
      if (session !== undefined && pending !== undefined) {
        const boundary = ctx.agents.turnBoundaryOf(session).lastStepBoundary;
        const route = session.requestHeader()?.config;
        if (
          boundary?.kind === "start" &&
          route?.provider === options.provider &&
          route.model === options.model
        ) {
          triggerUnpinRefresh(session, pending.throughSeq);
        }
      }
    }
    return next();
  }, { global: true, prepend: true });

  ctx.on("session/disposed", (session) => {
    const pending = pendingSessions.get(session);
    if (pending !== undefined) {
      pending.controller.abort(new Error("session disposed"));
      pendingSessions.delete(session);
    }
  });
}
