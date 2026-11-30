import { onPageUpdate, type TriggerResult } from './guard/on-update';

export { bylineProperties, uiResolver } from './ui/resolvers';
export {
  mcpAppendToPage,
  mcpEditSection,
  mcpGetPage,
  mcpListFlaggedEdits,
  mcpReplaceText,
  mcpRestorePage,
  mcpSafeUpdatePage,
} from './mcp/actions';

/**
 * Page trigger (`page-edits`): score, record, auto-restore. Takes the event only: Forge passes the
 * invocation context as a second argument, which must not reach onPageUpdate's `deps`. Returns
 * onPageUpdate's redelivery request, if any, since Forge reads it from the handler's return value.
 */
export async function onPageEvent(event: unknown): Promise<TriggerResult> {
  return onPageUpdate(event);
}
