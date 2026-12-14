// Use the same process policy as the host's own shell tools, keeping the
// native AGY schemas unchanged. A confined session must never fall back to
// running the original unconfined command when the backend is unavailable.
export async function commandArgv(ctx, exec, state, argv) {
  const service = ctx.get('sandboxPolicy')
  const policy = service?.resolve({ session: exec.agent.session })
  const research = state?.subagentRoleKind === 'research'
  if (!research && (!policy || policy.mode === 'danger-full-access')) return argv
  const sandbox = ctx.get('sandbox')
  if (!sandbox) throw new Error('DSH sandbox unavailable for this command')
  const effective = research
    ? { ...policy, workspaceRoot: state.cwd, mode: 'read-only', additionalWritableRoots: [] }
    : policy
  const confined = await sandbox.confine(argv, effective, exec.signal)
  exec.signal?.throwIfAborted()
  return confined.argv
}
