window.__ModuleLoader__.load({
  id: "@local/dsh-temp-session-workspace",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    const NS = "temp-session-workspace";
    const PANEL_ID = "temp-session-workspace";
    const COLLECTION_WS_ID = "virtual:temp-sessions";
    const CREATE_ENDPOINT = "/api/local/temp-session-workspace/create";
    const ABANDON_ENDPOINT = "/api/local/temp-session-workspace/abandon";
    const STATUS_ENDPOINT = "/api/local/temp-session-workspace/status";

    const zh = {
      "button.label": "临时会话",
      "collection.title": "临时会话",
      "session.untitled": "临时会话",
      "button.creating": "正在打开临时会话…",
      "error.createFailed": "创建临时会话失败：{message}",
      "action.retry": "重试",
    };

    const en = {
      "button.label": "Temp session",
      "collection.title": "Temp sessions",
      "session.untitled": "Temp session",
      "button.creating": "Opening temporary session…",
      "error.createFailed": "Failed to create temporary session: {message}",
      "action.retry": "Retry",
    };

    function TempFolderIcon({ size = 16 }) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 20 20",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          style: { flex: "none" },
        },
        h("path", {
          d: "M2.75 5.5A1.75 1.75 0 0 1 4.5 3.75h3.3l1.45 1.5h6.25a1.75 1.75 0 0 1 1.75 1.75v7.5a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75V5.5Z",
        }),
        h("path", { d: "M10 8.5v4M8 10.5h4" })
      );
    }

    async function postJson(url, body, keepalive = false) {
      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
        ...(keepalive ? { keepalive: true } : {}),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok !== true) {
        const message = payload && typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
        throw new Error(message);
      }
      return payload;
    }

    async function getJson(url) {
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok !== true) return null;
      return payload;
    }

    function normalizeSlash(p) {
      return typeof p === "string" ? p.replaceAll("\\", "/").replace(/\/+$/, "") : "";
    }

    // Watch a newly opened blank temp session:
    // - If the user sends a message (`blank === false`), keep its isolated directory.
    // - If the user switches away or closes the page without sending, automatically delete it!
    function watchBlankTempSession(ctx, info, activeWatchers) {
      const sessions = ctx.get("sessions");
      if (!sessions || typeof sessions.retainInfo !== "function" || !info.sessionId) return;

      const existingStop = activeWatchers.get(info.sessionId);
      if (existingStop) existingStop();

      const retainSource = sessions.retainInfo(info.sessionId);
      let seenActive = (retainSource.getSnapshot()?.referenceCount ?? 0) > 0;
      let settled = false;
      let releaseTimer = null;

      const cleanupWatcher = () => {
        settled = true;
        if (releaseTimer !== null) {
          clearTimeout(releaseTimer);
          releaseTimer = null;
        }
        unsubRetain();
        unsubList();
        if (typeof window !== "undefined") {
          window.removeEventListener("pagehide", onPageHide);
        }
        activeWatchers.delete(info.sessionId);
      };

      const isConfirmedNonBlank = () => {
        const summary = sessions.list?.getSnapshot?.()?.byId?.[info.sessionId];
        return summary !== void 0 && summary.blank === false;
      };

      const triggerAbandon = (useKeepalive = false) => {
        if (settled) return;
        if (isConfirmedNonBlank()) {
          cleanupWatcher();
          return;
        }
        cleanupWatcher();
        postJson(
          ABANDON_ENDPOINT,
          {
            sessionId: info.sessionId,
            workspaceId: info.workspaceId,
            cwd: info.cwd,
          },
          useKeepalive
        ).catch(() => {});
      };

      const evaluate = () => {
        if (settled) return;
        if (isConfirmedNonBlank()) {
          cleanupWatcher();
          return;
        }
        const snap = retainSource.getSnapshot();
        const mainCount = snap?.retainedBy?.mainView ?? 0;
        const totalCount = snap?.referenceCount ?? 0;

        if (mainCount > 0 || totalCount > 0) {
          seenActive = true;
          if (releaseTimer !== null) {
            clearTimeout(releaseTimer);
            releaseTimer = null;
          }
          return;
        }

        if (!seenActive) return;

        if (releaseTimer === null) {
          releaseTimer = setTimeout(() => {
            releaseTimer = null;
            const latestSnap = retainSource.getSnapshot();
            if ((latestSnap?.referenceCount ?? 0) > 0 || isConfirmedNonBlank()) return;
            triggerAbandon(false);
          }, 300);
        }
      };

      const onPageHide = () => {
        if (!settled && !isConfirmedNonBlank()) {
          triggerAbandon(true);
        }
      };

      const unsubRetain = retainSource.subscribe(evaluate);
      const unsubList =
        sessions.list && typeof sessions.list.subscribe === "function"
          ? sessions.list.subscribe(evaluate)
          : () => {};

      if (typeof window !== "undefined") {
        window.addEventListener("pagehide", onPageHide);
      }

      activeWatchers.set(info.sessionId, cleanupWatcher);
    }

    return {
      inject: ["slots", "locale", "sessions", "workspaces", "uiWorkspace", "remoteAccess"],
      apply(ctx) {
        const disposeLocale = ctx.locale.register(NS, { zh, en });
        const activeWatchers = new Map();
        const knownTempSessionIds = new Set();
        let tempBasePrefix = "/.dsh/temp-workspaces/";

        function isTempCwdPath(cwd) {
          if (typeof cwd !== "string" || cwd === "") return false;
          const norm = normalizeSlash(cwd);
          if (tempBasePrefix.startsWith("/")) {
            return norm.startsWith(tempBasePrefix) || norm.includes("/.dsh/temp-workspaces/temp-");
          }
          return norm.toLowerCase().startsWith(tempBasePrefix.toLowerCase());
        }

        function isTempSessionSummary(id, summary) {
          if (summary && typeof summary.cwd === "string" && summary.cwd !== "") {
            if (isTempCwdPath(summary.cwd)) return true;
            knownTempSessionIds.delete(id);
            return false;
          }
          if (knownTempSessionIds.has(id)) return true;
          return false;
        }

        const workspaces = ctx.get("workspaces");
        const sessions = ctx.get("sessions");
        const uiWorkspace = ctx.get("uiWorkspace");
        const remoteAccess = ctx.get("remoteAccess");
        const disposers = [];

        const notifyWorkspaceListeners = () => {
          const model = workspaces && workspaces.list;
          if (model && model.listeners instanceof Set) {
            model.snapshotDirty = true;
            for (const listener of [...model.listeners]) {
              try {
                listener();
              } catch {
                // Ignore
              }
            }
          }
        };

        // Fetch authoritative baseDir from Host once so custom baseDir also works seamlessly
        getJson(STATUS_ENDPOINT)
          .then((status) => {
            if (status && typeof status.baseDir === "string" && status.baseDir !== "") {
              tempBasePrefix = normalizeSlash(status.baseDir) + "/";
              if (Array.isArray(status.sessions)) {
                for (const item of status.sessions) {
                  if (item && typeof item.sessionId === "string") {
                    knownTempSessionIds.add(item.sessionId);
                  }
                }
              }
              notifyWorkspaceListeners();
            }
          })
          .catch(() => {});

        let origGetSessionSnap = sessions?.list?.getSnapshot
          ? sessions.list.getSnapshot.bind(sessions.list)
          : null;
        let origCreateSession = sessions && typeof sessions.create === "function"
          ? sessions.create.bind(sessions)
          : null;

        async function createBackendTempSession(options = {}) {
          const activeSessions = ctx.get("sessions") ?? sessions;
          const payload = await postJson(CREATE_ENDPOINT, { reuseBlank: true });
          const sessionId = payload.sessionId;
          knownTempSessionIds.add(sessionId);

          const rawNow = origGetSessionSnap ? origGetSessionSnap() : activeSessions?.list?.getSnapshot?.();
          if (activeSessions && !rawNow?.byId?.[sessionId]) {
            if (origCreateSession && typeof payload.cwd === "string") {
              const createReq = { sessionId, cwd: payload.cwd };
              if (typeof options.agentPreset === "string" && options.agentPreset) {
                createReq.agentPreset = options.agentPreset;
              }
              await origCreateSession(createReq).catch(() => {});
            } else if (typeof activeSessions.refresh === "function") {
              await activeSessions.refresh().catch(() => {});
            }
          }

          notifyWorkspaceListeners();

          watchBlankTempSession(
            ctx,
            {
              sessionId,
              workspaceId: payload.workspaceId,
              cwd: payload.cwd,
            },
            activeWatchers
          );

          return payload;
        }

        // 0. Intercept sessions.create for the virtual collection workspaceId (e.g. during
        //    UiWorkspaceService.restoreSelection -> connectWorkspace -> createNamed) BEFORE
        //    exposing `virtual:temp-sessions` in workspaces.list.getSnapshot().
        if (sessions && origCreateSession !== null) {
          sessions.create = async function patchedSessionsCreate(request) {
            if (request && request.workspaceId === COLLECTION_WS_ID) {
              const payload = await createBackendTempSession({
                agentPreset: request.agentPreset,
              });
              return payload.sessionId;
            }
            return origCreateSession(request);
          };
          disposers.push(() => {
            sessions.create = origCreateSession;
          });
        }

        async function createAndOpenNativeTempSession() {
          const activeUiWorkspace = ctx.get("uiWorkspace") ?? uiWorkspace;
          if (!activeUiWorkspace || typeof activeUiWorkspace.openSession !== "function") {
            throw new Error("Workspace UI service is not ready");
          }

          const payload = await createBackendTempSession();
          activeUiWorkspace.openSession(payload.sessionId);
          notifyWorkspaceListeners();

          return payload;
        }

        // 1. Mask raw `temp-YYYYMMDD-...` folder names in Conversation header breadcrumbs & Session hover cards
        if (sessions && sessions.list && origGetSessionSnap !== null) {
          const store = sessions.list;
          let lastRawSnap = null;
          let lastUntitledLabel = null;
          let lastMaskedSnap = null;

          store.getSnapshot = function patchedSessionsGetSnapshot() {
            const raw = origGetSessionSnap();
            const untitledLabel = ctx.locale.bind(NS)("session.untitled");
            if (lastMaskedSnap !== null && lastRawSnap === raw && lastUntitledLabel === untitledLabel) {
              return lastMaskedSnap;
            }

            let changed = false;
            const nextById = {};
            for (const id of Object.keys(raw.byId)) {
              const item = raw.byId[id];
              if (item && isTempSessionSummary(id, item)) {
                const hasExplicitTitle = typeof item.title === "string" && item.title.trim() !== "";
                const desiredTitle = hasExplicitTitle ? item.displayTitle : untitledLabel;
                if (item.cwd !== void 0 || item.displayTitle !== desiredTitle) {
                  const clone = { ...item, displayTitle: desiredTitle };
                  delete clone.cwd;
                  nextById[id] = clone;
                  changed = true;
                  continue;
                }
              }
              nextById[id] = item;
            }

            lastRawSnap = raw;
            lastUntitledLabel = untitledLabel;
            lastMaskedSnap = changed ? { ...raw, byId: nextById } : raw;
            return lastMaskedSnap;
          };

          disposers.push(() => {
            store.getSnapshot = origGetSessionSnap;
          });
        }

        // 2. Group all temporary sessions into a single virtual "临时会话" collection in the sidebar
        //    and display "临时会话" on the Hero workspace chip (with no raw temp-* folder names anywhere)
        if (workspaces && workspaces.list && typeof workspaces.list.getSnapshot === "function" && origGetSessionSnap !== null) {
          const wsModel = workspaces.list;
          const origGetWsSnap = wsModel.getSnapshot.bind(wsModel);

          let cachedBaseWs = null;
          let cachedTempKey = "";
          let cachedLabel = null;
          let cachedResult = null;

          wsModel.getSnapshot = function patchedWorkspacesGetSnapshot() {
            const base = origGetWsSnap();
            const collectionLabel = ctx.locale.bind(NS)("collection.title");
            const rawSessionSnap = origGetSessionSnap();
            const rawById = rawSessionSnap ? rawSessionSnap.byId : null;
            const rawIds = rawSessionSnap ? rawSessionSnap.ids : null;

            // Strip any accidentally remaining real temp-* workspaces from the UI list
            const cleanItems = base.items.filter((ws) => !isTempCwdPath(ws.path));
            const nonTempWorkspaceSessionIds = new Set();
            for (const ws of cleanItems) {
              if (Array.isArray(ws.sessionIds)) {
                for (const sid of ws.sessionIds) {
                  nonTempWorkspaceSessionIds.add(sid);
                }
              }
            }

            const tempIds = [];
            let earliestCreatedAt = Date.now();
            if (Array.isArray(rawIds) && rawById) {
              const liveTempSet = new Set();
              for (const sid of rawIds) {
                const entry = rawById[sid];
                if (!entry) continue;
                if (nonTempWorkspaceSessionIds.has(sid)) {
                  knownTempSessionIds.delete(sid);
                  continue;
                }
                if (isTempSessionSummary(sid, entry)) {
                  knownTempSessionIds.add(sid);
                  liveTempSet.add(sid);
                  tempIds.push(sid);
                  if (typeof entry.updatedAt === "number" && entry.updatedAt > 0 && entry.updatedAt < earliestCreatedAt) {
                    earliestCreatedAt = entry.updatedAt;
                  }
                }
              }
              for (const id of [...knownTempSessionIds]) {
                if (!rawById[id]) {
                  knownTempSessionIds.delete(id);
                }
              }
            } else {
              for (const id of knownTempSessionIds) {
                if (!nonTempWorkspaceSessionIds.has(id)) {
                  tempIds.push(id);
                }
              }
            }

            const tempKey = tempIds.join(",");
            if (
              cachedResult !== null &&
              cachedBaseWs === base &&
              cachedTempKey === tempKey &&
              cachedLabel === collectionLabel
            ) {
              return cachedResult;
            }

            if (tempIds.length === 0) {
              cachedBaseWs = base;
              cachedTempKey = tempKey;
              cachedLabel = collectionLabel;
              cachedResult = cleanItems.length === base.items.length ? base : { ...base, items: cleanItems };
              return cachedResult;
            }

            const virtualCollection = {
              workspaceId: COLLECTION_WS_ID,
              // Use a single space instead of `""`: `ui-workspace`'s `owningParentFolder` checks
              // `child.startsWith(root + "/")`, so `""` becomes `"/"` and nests every POSIX
              // workspace under `virtual:temp-sessions` in `workspace-tree` mode, while `" "`
              // renders invisibly in HTML and never matches any real directory prefix.
              path: " ",
              title: collectionLabel,
              sessionIds: tempIds,
              createdAt: new Date(earliestCreatedAt).toISOString(),
              updatedAt: new Date(0).toISOString(),
            };

            cachedBaseWs = base;
            cachedTempKey = tempKey;
            cachedLabel = collectionLabel;
            cachedResult = {
              ...base,
              items: [...cleanItems, virtualCollection],
            };
            return cachedResult;
          };

          const unsubSess = sessions.list.subscribe(notifyWorkspaceListeners);
          disposers.push(() => {
            unsubSess();
            wsModel.getSnapshot = origGetWsSnap;
            notifyWorkspaceListeners();
          });
        }

        // 3. Intercept clicking "+" on the "临时会话" collection row or picking "临时会话" in the Hero picker
        if (uiWorkspace) {
          if (typeof uiWorkspace.startSession === "function") {
            const origStartSession = uiWorkspace.startSession.bind(uiWorkspace);
            uiWorkspace.startSession = function patchedStartSession(workspaceId, options) {
              if (workspaceId === COLLECTION_WS_ID) {
                createAndOpenNativeTempSession().catch((err) => {
                  console.warn("new temp session failed:", err);
                });
                return;
              }
              return origStartSession(workspaceId, options);
            };
            disposers.push(() => {
              uiWorkspace.startSession = origStartSession;
            });
          }

          if (typeof uiWorkspace.openWorkspace === "function") {
            const origOpenWorkspace = uiWorkspace.openWorkspace.bind(uiWorkspace);
            uiWorkspace.openWorkspace = function patchedOpenWorkspace(workspaceId, beforeOpen, options) {
              if (workspaceId === COLLECTION_WS_ID) {
                return createAndOpenNativeTempSession().then((payload) => {
                  if (typeof beforeOpen === "function" && payload?.sessionId) {
                    beforeOpen(payload.sessionId);
                  }
                });
              }
              return origOpenWorkspace(workspaceId, beforeOpen, options);
            };
            disposers.push(() => {
              uiWorkspace.openWorkspace = origOpenWorkspace;
            });
          }
        }

        // 4. Disable drag-reorder, rename, and delete permissions on the virtual "临时会话" collection
        if (remoteAccess && typeof remoteAccess.source === "function") {
          const origSource = remoteAccess.source.bind(remoteAccess);
          const falseSource = {
            getSnapshot: () => false,
            subscribe: () => () => {},
          };
          remoteAccess.source = function patchedSource(kind, id, action) {
            if (
              kind === "workspace" &&
              id === COLLECTION_WS_ID &&
              (action === "workspace/insertBefore" ||
                action === "workspace/rename" ||
                action === "workspace/delete")
            ) {
              return falseSource;
            }
            return origSource(kind, id, action);
          };
          disposers.push(() => {
            remoteAccess.source = origSource;
          });
        }

        const unsubLocale = ctx.locale.subscribe(notifyWorkspaceListeners);
        disposers.push(unsubLocale);

        function TempSessionIcon(props) {
          const size = props && typeof props.size === "number" ? props.size : 16;
          return h(TempFolderIcon, { size });
        }

        function TempSessionLauncher() {
          const t = ctx.locale.bind(NS);
          const [error, setError] = React.useState(null);
          const launchedRef = React.useRef(false);

          const trigger = React.useCallback(async () => {
            setError(null);
            try {
              await createAndOpenNativeTempSession();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              setError(t("error.createFailed", { message: msg }));
            }
          }, [t]);

          React.useEffect(() => {
            if (launchedRef.current) return;
            launchedRef.current = true;
            trigger();
          }, [trigger]);

          return h(
            "div",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: "100%",
                gap: "12px",
                padding: "24px",
                color: "var(--dsw-alias-label-secondary)",
                fontSize: "13px",
              },
            },
            h("span", null, error || t("button.creating")),
            error &&
              h(
                "button",
                {
                  type: "button",
                  style: {
                    padding: "6px 14px",
                    borderRadius: "8px",
                    border: "1px solid var(--dsw-alias-border-l2)",
                    background: "var(--dsw-alias-bg-layer-1)",
                    color: "var(--dsw-alias-label-primary)",
                    cursor: "pointer",
                  },
                  onClick: trigger,
                },
                t("action.retry")
              )
          );
        }

        const disposeSidebarRow = ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register(
            {
              name: "sidebar.panellist",
              id: PANEL_ID,
              order: -10,
              label: () => ctx.locale.bind(NS)("button.label"),
              locale: NS,
            },
            TempSessionIcon
          )
        );

        const disposeMain = ctx.slots.inject("main", () =>
          ctx.slots.register(
            {
              name: "main",
              key: PANEL_ID,
              locale: NS,
            },
            TempSessionLauncher
          )
        );

        return () => {
          for (const stop of activeWatchers.values()) stop();
          activeWatchers.clear();
          for (const d of disposers.reverse()) {
            try {
              d();
            } catch {
              // Ignore
            }
          }
          disposeSidebarRow();
          disposeMain();
          disposeLocale();
        };
      },
    };
  },
});
