// Adapted from TideDra/dsh-fork-to-workspace (MIT, see LICENSE.fork-to-workspace).
import * as React from "react";
import { Button, Modal, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ClientContext } from "./client-compat.js";
import { forkLabels } from "./fork-locales.js";
import { errorMessage } from "./contracts.js";

const namespace = "archive-manager-fork";
const actionSlot = "conversation.chat.assistant-actions";
const dialogId = "fork-to-workspace.modal";
export const forkStyles = `
.dsham-fork .ftw-source { margin-bottom: 12px; overflow-wrap: anywhere; font-weight: 500 }
.dsham-fork .ftw-list { display: grid; gap: 6px; max-height: min(40vh, 320px); overflow: auto }
.dsham-fork .ftw-item { text-align: start; cursor: pointer; border-radius: 10px; padding: 9px 12px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); display: grid; min-width: 0; gap: 3px }
.dsham-fork .ftw-item:hover, .dsham-fork .ftw-item[aria-selected=true] { background: var(--dsw-alias-bg-layer-2) }
.dsham-fork .ftw-item[aria-selected=true] { border-color: var(--dsw-alias-brand-primary) }
.dsham-fork .ftw-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.dsham-fork .ftw-item small { float: right; margin-inline-start: 6px }
.dsham-fork .ftw-item small, .dsham-fork .ftw-path { font-size: 12px; color: var(--dsw-alias-label-secondary) }
.dsham-fork .ftw-add-btn { margin-top: 8px; width: 100% }
.dsham-fork [role=alert] { overflow-wrap: anywhere; color: var(--dsw-alias-state-error-primary, #cf3737) }
.dsham-fork-turn { display: inline-flex; width: calc(28px + var(--dsh-content-font-delta, 0px));
  aspect-ratio: 1; padding: 6px; background: transparent; border: 0; border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-tertiary); cursor: pointer }
.dsham-fork-turn svg { width: 100%; height: 100% }
.dsham-fork-turn[aria-disabled=true] { opacity: .4; cursor: not-allowed }
.dsham-fork-turn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2) }
`;

interface Request { sessionId: string; displayTitle: string; atSeq?: number; turn?: number }
interface Tail {
	seq: number; turn: number; branchUnavailable?: boolean;
	closing?: { finalNode: { seq: number; messageId?: string } };
}
interface Chat {
	nodes: ReadonlyMap<string, { kind: string; anchorSeq?: number; data: Tail }>;
	locations: { getTurn(turn: number): readonly string[] };
}
interface ActionProps {
	messageId: string; sessionId: string;
	useAccess(action: "session/fork"): boolean;
	useChat<T>(select: (snapshot: Chat) => T): T;
}
interface DirectoryProps {
	open: boolean; busy: boolean;
	onPicked(path: string): void; onCancel(): void; onError(message: string): void;
}
interface OverlayProps {
	renderFactorySlot?(name: "directory.browser", props: DirectoryProps, options: { fallback: React.ReactNode }): React.ReactNode;
}

// Hosts without a directory browser may still offer a native picker.
function NativePicker({ pick }: { pick: () => Promise<void> }) {
	const started = React.useRef(false);
	React.useEffect(() => {
		if (started.current) return;
		started.current = true;
		void pick();
	}, [pick]);
	return null;
}

// Each rendered assistant message reads the same snapshot. Index its tails once.
const tails = new WeakMap<Chat, Map<string, Tail>>();
export function tailForMessage(chat: Chat, messageId: string) {
	let index = tails.get(chat);
	if (!index) {
		index = new Map();
		for (const node of chat.nodes.values()) {
			if (node.kind !== "turn-tail") continue;
			const data = node.data;
			const final = data.closing?.finalNode;
			if (!final?.messageId) continue;
			const keys = chat.locations.getTurn(data.turn);
			let unavailable = data.branchUnavailable;
			for (let i = keys.length - 1; i >= 0; --i) {
				const later = chat.nodes.get(keys[i]);
				if (!later || ["turn-tail", "turn-process", "turn-max-tokens"].includes(later.kind)) continue;
				if ((later.anchorSeq ?? -1) > final.seq) unavailable = true;
				break;
			}
			index.set(final.messageId, { seq: data.seq, turn: data.turn, branchUnavailable: unavailable });
		}
		tails.set(chat, index);
	}
	return index.get(messageId);
}

function ForkIcon() {
	return <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
		<circle cx="5" cy="4.5" r="1.8" /><circle cx="5" cy="15.5" r="1.8" />
		<path d="M5 6.3v7.4M5 6.3Q5 10 10 10M10 10q0-1 1-1h2l1 1h3q1 0 1 1v4q0 1-1 1h-6q-1 0-1-1z" />
	</svg>;
}

export function installWorkspaceFork(ctx: ClientContext) {
	const access = ctx.get("remoteAccess");
	if (!access) return;
	ctx.effect(() => ctx.locale.register(namespace, forkLabels), "archive-manager: workspace fork locale");
	const t = ctx.locale.bind(namespace);
	const ordinary = (id: string) => !["side", "subagent"].includes(ctx.sessions.list.getSnapshot().byId[id]?.origin ?? "");
	let pending: Request | null = null;
	const listeners = new Set<() => void>();
	function publish(next: Request | null) {
		pending = next;
		for (const notify of listeners) notify();
	}
	function subscribe(notify: () => void) {
		listeners.add(notify);
		return () => { listeners.delete(notify); };
	}

	function TurnFork({ sessionId, messageId, useAccess, useChat }: ActionProps) {
		const allowed = useAccess("session/fork");
		const tail = useChat(snapshot => tailForMessage(snapshot, messageId));
		if (!allowed || !tail || !ordinary(sessionId)) return null;
		const label = t(tail.branchUnavailable ? "unavailable" : "branch");
		return <Tooltip label={label} side="bottom" openOnClick={tail.branchUnavailable}>
			<button type="button" className="dsham-fork-turn ftw-turn-btn" aria-label={label} aria-disabled={tail.branchUnavailable || undefined}
				onClick={tail.branchUnavailable ? undefined : () => publish({
					sessionId, atSeq: tail.seq, turn: tail.turn,
					displayTitle: ctx.sessions.list.getSnapshot().byId[sessionId]?.displayTitle || sessionId,
				})}>
				<ForkIcon />
			</button>
		</Tooltip>;
	}

	function Picker({ request, renderFactorySlot }: OverlayProps & { request: Request }) {
		const store = ctx.workspaces.list;
		const snapshot = React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot());
		const items = snapshot.items.filter(item => item.path?.trim());
		const current = items.find(item => item.sessionIds.includes(request.sessionId))?.workspaceId;
		const [selected, select] = React.useState<string>();
		const target = selected ?? items.find(item => item.workspaceId !== current)?.workspaceId ?? current;
		const [picking, setPicking] = React.useState(false);
		const [busy, setBusy] = React.useState(false);
		const [error, setError] = React.useState("");
		const [created, setCreated] = React.useState<string>();
		const ui = ctx.get("uiWorkspace");
		const dismiss = () => { if (!busy && !picking) publish(null); };

		async function addFolder(path: string) {
			setBusy(true);
			try {
				const existing = items.find(item => item.path === path);
				const workspace = existing ?? await ctx.workspaces.create({ path });
				select(workspace.workspaceId);
			} catch (reason) { setError(errorMessage(reason)); }
			finally { setPicking(false); setBusy(false); }
		}

		async function pickNative() {
			try {
				const path = await ui?.pickDirectory();
				if (path) await addFolder(path);
			} catch (reason) { setError(errorMessage(reason)); }
			finally { setPicking(false); }
		}

		async function confirm() {
			if (!ui || !target || busy || picking) return;
			setBusy(true);
			setError("");
			try {
				let child = created;
				if (!child) {
					const registry = ctx.get("remote.workspaceRegistry");
					if (!registry) throw new Error("Workspace service unavailable");
					const result = await registry.forkSessionToWorkspace({
						sessionId: request.sessionId, workspaceId: target, allowMigration: false,
						...(request.atSeq === undefined ? {} : { atSeq: request.atSeq }),
					});
					if (!result.ok) throw new Error(result.error.message);
					const payload = result.value;
					if (!payload.ok) {
						if (payload.sessionId) {
							setCreated(payload.sessionId);
							setError(t("partial", { id: payload.sessionId, message: payload.message }));
							return;
						}
						if (payload.code === "session/migration-required") throw new Error(t("migration"));
						if (payload.code === "session/fork-unavailable") throw new Error(t("noTurn"));
						throw new Error(payload.message);
					}
					child = payload.sessionId;
					setCreated(child);
				}
				await ui.openSession(child);
				publish(null);
			} catch (reason) { setError(t("failed", { message: errorMessage(reason) })); }
			finally { setBusy(false); }
		}

		const fallback = picking ? <NativePicker pick={pickNative} /> : null;
		return <>
			<Modal open={!picking} onClose={dismiss} title={t("title")} closeLabel={t("close")} description={t("description")}
				className="dsham-fork" footer={<>
					<Button disabled={busy} onClick={dismiss}>{t("cancel")}</Button>
					<Button disabled={!ui || !target || busy} variant="primary" onClick={confirm}>
						{t(busy ? "submitting" : created ? "open" : "confirm")}
					</Button>
				</>}>
				<div className="ftw-source">{request.displayTitle}
					{request.turn !== undefined && " (" + t("turn", { turn: String(request.turn) }) + ")"}
				</div>
				<div className="ftw-list" role="listbox" aria-label={t("title")}>
					{items.map(item => <button type="button" key={item.workspaceId} className="ftw-item" role="option"
						aria-selected={target === item.workspaceId} disabled={busy || !!created} onClick={() => select(item.workspaceId)}>
						<span>{current === item.workspaceId && <small>{t("current")}</small>}{item.title || item.path}</span>
						<span className="ftw-path" title={item.path}>{item.path}</span>
					</button>)}
				</div>
				<Button className="ftw-add-btn" variant="outline" disabled={busy || !!created || (!renderFactorySlot && !ui?.pickDirectory)}
					onClick={() => { setError(""); setPicking(true); }}>{t("add")}</Button>
				{error && <p role="alert">{error}</p>}
			</Modal>
			{renderFactorySlot ? renderFactorySlot("directory.browser", {
				open: picking, busy, onPicked: addFolder, onCancel: () => setPicking(false),
				onError: message => { setPicking(false); setError(message); },
			}, { fallback }) : fallback}
		</>;
	}

	function Overlay(props: OverlayProps) {
		const request = React.useSyncExternalStore(subscribe, () => pending);
		return request && <Picker {...props} request={request} />;
	}

	// The standalone plugin uses these two slot IDs at priority zero. Give it
	// precedence while both bundles are installed, then take over when it unloads.
	ctx.slots.inject("shell.overlay", () => ctx.slots.register({
		name: "shell.overlay", id: dialogId, order: 50, priority: 1,
	}, Overlay));
	ctx.slots.inject(actionSlot, () => ctx.slots.register({
		name: actionSlot, id: "fork-to-workspace.assistant-action", order: 200, priority: 1,
	}, TurnFork));
	ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({
		name: "contextMenu.icon", key: "archive-manager.fork",
	}, ForkIcon));
	const menus = ctx.get("contextMenus");
	if (menus) ctx.effect(() => menus.register({
		id: "archive-manager.fork", target: "session", order: 310,
		observe: target => target ? [ctx.locale, access.source("session", target.sessionId, "session/fork")] : [],
		resolve: ({ sessionId, displayTitle }) => {
			const standalone = ctx.slots.entries("shell.overlay").some(entry =>
				entry.options.id === dialogId && (entry.options.priority ?? 0) === 0);
			if (standalone || !ordinary(sessionId) || !access.source("session", sessionId, "session/fork").getSnapshot()) return [];
			return [{
				id: "fork-to-workspace", label: t("menu"), icon: { key: "archive-manager.fork" },
				run: () => publish({ sessionId, displayTitle: displayTitle || sessionId }),
			}];
		},
	}), "archive-manager: workspace fork menu");
}
