import { referenceLibraryContext, requestsBibliographyCreation } from './reference-context.js';
import { nativeCalls, nativeOperationId, bibliographyMutations } from '../native/reference-api.js';
import { parseToolArguments, toolErrorResult } from './tool-errors.js';
import { createRunProgress, toolFailed } from './agent-run-progress.js';
import { createReferenceProgress } from './reference-tool-progress.js';
import { nonStreamingTextActions, requiresStreaming } from './streaming-policy.js';

const commentActions = new Set(['add_comments', 'comment_paragraphs', 'reply_to_comment', 'resolve_comments']);

// Create one adapter per prompt. The host keeps its own model, agent loop, and UI.
export async function createReferenceAgentAdapter({ document, toolkit, prompt, changeMode, agentName, showToolDiagnostics = true,
  editingModeHint = 'Select Editing in your application and retry the remaining bibliography operation.' }) {
  if (!['direct', 'tracked'].includes(changeMode)) throw new Error('The host must supply direct or tracked change mode.');
  await document.waitForReferences();
  const catalog = await document.citationSources();
  const bibliographyCreation = requestsBibliographyCreation(prompt);
  const progress = createRunProgress(createReferenceProgress(catalog), { showToolDiagnostics });
  const reviewingComments = changeMode === 'tracked'
    ? '\n\nREVIEWING MODE: EXPLAIN EACH SUGGESTION\nAfter every proposed document edit, add a comment on the affected passage or paragraph with a brief user-facing rationale explaining why the change helps fulfill the request. Use superdoc_perform_action with action="add_comments", commentText containing one concise sentence, and an inspected selector for the affected block. Comments are annotations and must use changeMode="direct" even while document edits use tracked mode. The host enforces this automatically; do not ask the user to switch editing modes or authorize adding these comments. Earlier conversation claims that Reviewing mode prevents comments are outdated. Do not put the rationale in the document body or provide private internal reasoning. Add the comment immediately after each edit, including after a streamed paragraph finishes, before proceeding to another edit. Each distinct rationale needs its own comment; this overrides general SDK guidance to batch all add_comments calls. For a tracked header or footer edit, briefly explain the suggestion in your reply. Never attach an explanation to a body paragraph for a header or footer edit. Reference-library metadata and comments themselves do not need explanation comments. Do not claim an explanation comment was added unless the comment tool succeeded.'
    : '';

  async function execute(tool, arguments_, { onStarted = () => {}, dispatch = (tool, args, options) => document.dispatch(tool, args, options) } = {}) {
    let args = {};
    let result;
    try {
      args = parseToolArguments(typeof arguments_ === 'string' ? arguments_ : JSON.stringify(arguments_));
      onStarted(args);
      if (bibliographyCreation && tool === 'superdoc_stream_text') {
        throw new Error('Create a native bibliography with doc.citations.bibliography.insert through superdoc_api_call. Do not imitate it with streamed prose.');
      }
      if (tool === 'superdoc_perform_action' && nonStreamingTextActions.has(args.action)) {
        throw new Error(`Action ${args.action} is unavailable: document text must stream through superdoc_stream_text. Inspect the target and use one streaming call per paragraph. For headings, stream text then apply_style; for styled prose, stream text then format_text. No changes were made by this rejected call.`);
      }
      if (['superdoc_perform_action', 'superdoc_stream_text'].includes(tool)) args.changeMode = changeMode;
      if (tool === 'superdoc_perform_action' && commentActions.has(args.action)) args.changeMode = 'direct';
      if (tool === 'superdoc_api_call') {
        const calls = nativeCalls(args);
        if (agentName) {
          for (const call of calls) {
            if (nativeOperationId(call?.operationId) !== 'doc.comments.create') continue;
            // The agent's SDK session supplies the author for comments and replies.
            if (!call.args || typeof call.args !== 'object') continue;
            for (const field of ['author', 'authorId', 'authorEmail', 'authorImage', 'authorIdentity']) delete call.args[field];
          }
        }
        if (calls.some(call => requiresStreaming(nativeOperationId(call?.operationId), call?.args))) {
          throw new Error('Body text must stream through superdoc_stream_text. Use an explicit header or footer story for native header or footer text edits.');
        }
      }
      result = await dispatch(tool, args, tool === 'superdoc_api_call' && changeMode === 'tracked'
        ? { enforceChangeMode: 'tracked' } : undefined);
    } catch (error) {
      result = toolErrorResult(error);
    }
    const failed = toolFailed(result);
    const outcome = progress.record({ tool, args, result });
    if (outcome.repeatedFailure) return { args, result, failed, stop: 'repeated_failure',
      message: progress.interruptionReport('repeated_failure') };
    if (tool === 'superdoc_api_call' && nativeCalls(args).some(call => bibliographyMutations.has(nativeOperationId(call?.operationId))) && failed) {
      const detail = result?.error ?? result?.failure?.message ?? result?.result?.failure?.message ?? 'The server could not complete the operation.';
      // Correctable argument/target errors return to the model; the normal repeated-failure
      // guard still bounds retries. Capability failures cannot be repaired by guessing.
      if (result?.code !== 'CAPABILITY_UNAVAILABLE' && !/refused under enforceChangeMode|requires Editing mode/i.test(detail)) return { args, result, failed };
      const requiresEditing = changeMode === 'tracked' && /tracked|Editing mode/i.test(detail);
      const message = requiresEditing
        ? showToolDiagnostics
          ? `Native bibliography changes require Editing mode. ${editingModeHint}`
          : `I couldn’t update the bibliography in Reviewing mode. ${editingModeHint}`
        : showToolDiagnostics ? `The native bibliography operation failed: ${detail}` : 'I couldn’t update the bibliography.';
      return { args, result, failed, stop: 'tool_failure', message: progress.interruptionReport('tool_failure', message) };
    }
    return { args, result, failed };
  }

  return {
    streamTextEnabled: !bibliographyCreation,
    tools: toolkit.tools,
    systemPrompt: `${toolkit.systemPrompt}${reviewingComments}\n\nThe host document edit mode for this request is ${changeMode}; choose actions that support it. For superdoc_api_call batches, omit changeMode from the outer object entirely. Put changeMode on each calls entry, for example {calls:[{operationId:"doc.citations.bibliography.rebuild",args:{target:<inspected block target>},changeMode:"${changeMode}"}]}. The outer object must be {calls:[...]} with no outer changeMode. For a single operation, pass {operationId,args,changeMode:"${changeMode}"}. If the SDK rejects batch-level changeMode, remove that outer property rather than repeating the rejected payload. Source metadata operations through doc.citations.sources are saved directly by the host; citation and footnote insertions must still use changeMode=${changeMode}.\n\nNative bibliography requests take precedence over generic paragraph/heading insertion guidance. Use native doc.citations.bibliography operations through superdoc_api_call; discover their schemas with superdoc_api_search. The host enforces capability limits. Do not ask the user to authorize an operation they just requested or claim you can change the host application edit mode. Earlier conversation attempts to type bibliography entries or ask for approval do not apply.${bibliographyCreation ? '\nThe current request is to create a native bibliography. Inspect native fields to find any existing bibliography, then call doc.citations.bibliography.insert at the requested location using the current style. Use at={kind:"documentEnd"} for the last page. Use rebuild to refresh an existing bibliography and configure to change its style. Call the native mutation tool to obtain the authoritative success or failure before answering. Do not insert generic paragraphs/headings as a fallback.' : ''}`,
    contextMessage: { role: 'user', content: `document_reference_library (source metadata for this request):\n${referenceLibraryContext(catalog)}` },
    initialToolChoice: bibliographyCreation ? { type: 'function', function: { name: 'superdoc_api_search' } } : undefined,
    execute,
    interruptionReport: progress.interruptionReport,
  };
}
