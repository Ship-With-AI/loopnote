import { controlSafeDisplay } from '../domain/path-bytes.js';
import { RENAME_MAP } from '../domain/product-identity.js';
import { parseCanonicalReviewExport, type ReviewExport } from './review-export.js';

function fenceFor(value: string): string {
  const runs = value.match(/`+/gu) ?? [];
  const longest = runs.reduce((length, run) => Math.max(length, run.length), 2);
  return '`'.repeat(longest + 1);
}

function appendFencedData(lines: string[], label: string, value: string): void {
  const fence = fenceFor(value);
  lines.push(label, `${fence}text`, value, fence);
}

function appendAnchor(
  lines: string[],
  comment: ReviewExport['files'][number]['comments'][number],
  exactPatch: boolean,
): void {
  const { anchor } = comment;
  lines.push(
    `Side: \`${exactPatch ? (anchor.side === 'base' ? 'preimage' : 'postimage') : anchor.side}\``,
    `Recorded line: ${anchor.line} (hint only)`,
    `Blob: \`${anchor.blobOid}\``,
    `Context hash: \`${anchor.contextHash.algorithm}:${anchor.contextHash.value}\``,
  );
  appendFencedData(lines, 'Repository-relative path:', anchor.path.utf8 ?? anchor.path.bytesBase64url);
  appendFencedData(lines, 'Selected text:', anchor.selectedText);
  const context: string[] = [];
  for (const line of anchor.context.before) context.push(`${line.line}: ${line.text}`);
  context.push(`${anchor.context.target.line}: ${anchor.context.target.text}`);
  for (const line of anchor.context.after) context.push(`${line.line}: ${line.text}`);
  appendFencedData(lines, 'Nearby context:', context.join('\n'));
}

function appendComment(
  lines: string[],
  comment: ReviewExport['files'][number]['comments'][number],
  exactPatch: boolean,
): void {
  lines.push(`### ${comment.id}`);
  appendAnchor(lines, comment, exactPatch);
  appendFencedData(lines, 'Review feedback:', comment.body);
}

// D-04: walks a V7 comment's `replies` in order, labelling each message by author and its
// absolute ISO timestamp, the comment itself counted as message 1. A comment from a V1-V6
// document (no `replies` field at all) or a V7 comment with no replies renders nothing extra —
// the existing comment material is untouched either way. Every body goes through
// `appendFencedData`, the same dynamic-fence defence already applied to comment bodies and
// selector labels; reply bodies are the same class of untrusted input (30-RESEARCH.md
// Pitfall 4). No clock, locale or relative-time value is read: every timestamp comes straight
// from the document, so this stays a total function of its canonical bytes (Pitfall 5).
function appendConversation(lines: string[], comment: ReviewExport['files'][number]['comments'][number]): void {
  if (!('replies' in comment) || comment.replies.length === 0) return;
  lines.push('', `Conversation (${comment.replies.length + 1} messages):`, '');
  lines.push(`Message 1 — developer at ${comment.createdAt}${comment.agent.received ? '' : ' (never received by the agent)'}`);
  appendFencedData(lines, 'Body:', comment.body);
  let index = 1;
  for (const reply of comment.replies) {
    index += 1;
    const suffix = reply.agent !== undefined && !reply.agent.received ? ' (never received by the agent)' : '';
    lines.push(`Message ${index} — ${reply.author} at ${reply.createdAt}${suffix}`);
    appendFencedData(lines, 'Body:', reply.body);
  }
}

export function renderReviewMarkdown(canonicalBytes: Uint8Array): string {
  const document = parseCanonicalReviewExport(canonicalBytes);
  const exactPatch = 'patch' in document;
  const standalone = 'standalone' in document;
  const uncommitted = 'uncommitted' in document;
  const lines: string[] = [`# ${RENAME_MAP.displayName} Export`, ''];

  if (exactPatch) {
    lines.push(
      '## Exact patch',
      `Accepted draft revision: ${document.acceptedDraftRevision}`,
      `Exported at: ${document.exportedAt}`,
      `Patch digest: \`${document.patch.digest}\``,
      `Validation target: \`${document.patch.validationTarget.kind}\``,
      `Review key: \`${document.patch.reviewKey}\``,
      'Anchor sides: `Preimage` and `Postimage`.',
      '',
      '## Frozen patch files',
    );
    if (document.patch.snapshot.files.length === 0) {
      lines.push('No changed files were recorded.');
    } else {
      for (const file of document.patch.snapshot.files) {
        lines.push(
          '',
          `### ${file.id}`,
          `Status: \`${file.status.kind}\``,
          `Old mode: \`${file.oldMode}\``,
          `New mode: \`${file.newMode}\``,
          `Availability: \`${file.availability.kind}\``,
        );
        if (file.oldPath !== undefined) {
          appendFencedData(lines, 'Raw preimage path:', file.oldPath.utf8 ?? file.oldPath.bytesBase64url);
        }
        if (file.newPath !== undefined) {
          appendFencedData(lines, 'Raw postimage path:', file.newPath.utf8 ?? file.newPath.bytesBase64url);
        }
      }
    }
  } else if (standalone) {
    lines.push(
      '## Standalone files',
      `Accepted draft revision: ${document.acceptedDraftRevision}`,
      `Exported at: ${document.exportedAt}`,
      'Original arguments:',
    );
    if (document.standalone.originalArguments.length === 0) {
      lines.push('No arguments were recorded.');
    } else {
      let index = 0;
      for (const argument of document.standalone.originalArguments) {
        index += 1;
        appendFencedData(lines, `Argument ${index}:`, controlSafeDisplay(argument));
      }
    }
    lines.push(
      `Resolved paths: ${document.standalone.resolvedPaths.length}`,
      `Snapshot chain: ${document.standalone.snapshotChain.join(' → ')}`,
      'Anchor side: `Head` (current content).',
      '',
      '## Standalone file digests',
    );
    if (document.standalone.fileDigests.length === 0) {
      lines.push('No file digests were recorded.');
    } else {
      for (const digest of document.standalone.fileDigests) {
        appendFencedData(lines, `File digest (sha256 ${digest.sha256}):`, digest.path.utf8 ?? digest.path.bytesBase64url);
      }
    }
    if ('workingTreeChangedAfterFinalSnapshot' in document) {
      lines.push(
        '',
        '## Working tree drift',
        `Changed since final snapshot: ${document.workingTreeChangedAfterFinalSnapshot.changed ? 'yes' : 'no'}`,
      );
      for (const driftPath of document.workingTreeChangedAfterFinalSnapshot.paths) {
        appendFencedData(lines, 'Changed path:', driftPath.utf8 ?? driftPath.bytesBase64url);
      }
    }
  } else if (uncommitted) {
    lines.push(
      '## Uncommitted scope',
      `Accepted draft revision: ${document.acceptedDraftRevision}`,
      `Exported at: ${document.exportedAt}`,
      `Source kind: \`${document.uncommitted.sourceKind}\``,
    );
    if (document.uncommitted.baseCommitOid !== undefined) {
      lines.push(`Base commit: \`${document.uncommitted.baseCommitOid}\``);
    }
    lines.push(
      `Review key: \`${document.uncommitted.reviewKey}\``,
      `Snapshot chain: ${document.uncommitted.snapshotChain.join(' → ')}`,
      'Anchor side: `Head` (current content).',
      '',
      '## Working tree drift',
      `Changed since final snapshot: ${document.workingTreeChangedAfterFinalSnapshot.changed ? 'yes' : 'no'}`,
    );
    for (const driftPath of document.workingTreeChangedAfterFinalSnapshot.paths) {
      appendFencedData(lines, 'Changed path:', driftPath.utf8 ?? driftPath.bytesBase64url);
    }
  } else {
    lines.push(
      '## Pinned comparison',
      `Accepted draft revision: ${document.acceptedDraftRevision}`,
      `Exported at: ${document.exportedAt}`,
      `Base commit: \`${document.comparison.selectedBase.launchOid}\``,
      `Head commit: \`${document.comparison.selectedHead.launchOid}\``,
      `Merge base: \`${document.comparison.mergeBaseOid}\``,
      `Comparison key: \`${document.comparison.comparisonKey}\``,
    );
    if ('range' in document) {
      lines.push(
        '## Review scope',
        `Base commit: \`${document.range.baseOid}\``,
        `Head commit: \`${document.range.headOid}\``,
        `Review key: \`${document.range.reviewKey}\``,
      );
      appendFencedData(lines, 'Requested base:', controlSafeDisplay(document.range.requestedBase));
      appendFencedData(lines, 'Requested head:', controlSafeDisplay(document.range.requestedHead));
      lines.push('Ordered Git pathspecs:');
      let index = 0;
      for (const pathspec of document.range.pathspecs) {
        index += 1;
        appendFencedData(lines, `Pathspec ${index}:`, controlSafeDisplay(pathspec));
      }
      lines.push('');
    }
    appendFencedData(lines, 'Base label:', document.comparison.selectedBase.label);
    appendFencedData(lines, 'Head label:', document.comparison.selectedHead.label);
    lines.push(
      '',
      '## Drift observation',
      `Observed at: ${document.drift.observedAt}`,
      `Acknowledged: ${document.drift.acknowledged ? 'yes' : 'no'}`,
      `Base selector: ${document.drift.base.status}; launch \`${document.drift.base.launchOid}\`; current \`${document.drift.base.currentOid ?? 'unavailable'}\``,
      `Head selector: ${document.drift.head.status}; launch \`${document.drift.head.launchOid}\`; current \`${document.drift.head.currentOid ?? 'unavailable'}\``,
    );
  }

  lines.push('', '## Summary');
  if (document.summary.markdown === null) {
    lines.push('No summary provided');
  } else {
    appendFencedData(lines, 'Review summary:', document.summary.markdown);
  }

  lines.push('', '## Open actionable requests');
  let actionable = 0;
  for (const file of document.files) {
    const verified = [];
    for (const comment of file.comments) {
      if (comment.state === 'open' && comment.verification.state === 'verified') verified.push(comment);
    }
    if (verified.length === 0) continue;
    actionable += verified.length;
    lines.push('', '### Path');
    appendFencedData(lines, 'Repository-relative path:', file.path.utf8 ?? file.path.bytesBase64url);
    for (const comment of verified) {
      lines.push('');
      appendComment(lines, comment, exactPatch);
      appendConversation(lines, comment);
    }
  }
  if (actionable === 0) lines.push('No open actionable requests.');

  lines.push('', '## Needs reviewer attention');
  const attention = [];
  for (const file of document.files) {
    for (const comment of file.comments) {
      if (comment.state === 'open' && comment.verification.state !== 'verified') attention.push(comment);
    }
  }
  if (attention.length === 0) {
    lines.push('No open comments need reviewer attention.');
  } else {
    for (const comment of attention) {
      lines.push('', `### ${comment.id}`, `Anchor state: \`${comment.verification.state}\` (${comment.verification.reason})`);
      appendAnchor(lines, comment, exactPatch);
      appendFencedData(lines, 'Review feedback:', comment.body);
      appendConversation(lines, comment);
    }
  }

  // D-04: kept strictly behind schemaVersion 7 — V1-V6 output must stay byte-identical. Lists
  // every comment, open or resolved, holding at least one developer message (the comment
  // itself, counted as message 1, or a developer reply) the agent never received or never
  // answered; derived from the document at render time, never a stored count.
  // CR-01 (30-REVIEW): the file path is attacker-controllable — any name a file on the
  // reviewed branch can carry, backticks, newlines and control bytes included — so it goes
  // through `appendFencedData`'s dynamic-length fence, exactly like every other path this
  // renderer emits, and is never interpolated into an inline span. Fencing (rather than an
  // escaped inline span) also keeps the path byte-identical to the one the "Open actionable
  // requests" section already prints for the same file, so the applying agent never sees two
  // spellings of one path. Entries are grouped under their file's single path block, mirroring
  // that section's "path, then its comments" shape. `comment.id` is schema-constrained to
  // `comment_<uuid>` (CommentIdSchema), so it carries no Markdown structure and stays inline.
  if (document.schemaVersion === 7) {
    lines.push('', '## Unanswered at Finish');
    let unanswered = 0;
    for (const file of document.files) {
      const entries: string[] = [];
      for (const comment of file.comments) {
        const positions: number[] = [];
        if (!comment.agent.received || !comment.agent.answered) positions.push(1);
        comment.replies.forEach((reply, replyIndex) => {
          if (reply.agent !== undefined && (!reply.agent.received || !reply.agent.answered)) {
            positions.push(replyIndex + 2);
          }
        });
        if (positions.length > 0) {
          entries.push(`- \`${comment.id}\`: message${positions.length > 1 ? 's' : ''} ${positions.join(', ')}`);
        }
      }
      if (entries.length === 0) continue;
      unanswered += entries.length;
      lines.push('');
      appendFencedData(lines, 'Repository-relative path:', file.path.utf8 ?? file.path.bytesBase64url);
      lines.push(...entries);
    }
    if (unanswered === 0) lines.push('No threads are unanswered at Finish.');
  }
  lines.push(
    '',
    `Resolved comments: ${document.counts.resolved}. Full history remains in canonical JSON.`,
    '',
    '## Applying-agent instructions',
    exactPatch
      ? 'Before editing, verify the exact patch digest, frozen snapshot facts, relevant blob, repository-relative path, preimage/postimage side, exact selected text, and context hash.'
      : standalone
        ? 'Before editing, verify the standalone review key, snapshot chain, relevant blob, repository-relative path, head side, exact selected text, and context hash.'
        : uncommitted
          ? 'Before editing, verify the uncommitted review key, snapshot chain, relevant blob, repository-relative path, head side, exact selected text, and context hash.'
          : 'Before editing, verify the pinned comparison commit, relevant blob, repository-relative path, base/head side, exact selected text, and context hash.',
    'Line number is a navigation hint, never editing authority.',
    'Do not guess, fuzzy-match, silently relocate, or apply resolved feedback.',
    'Do not apply stale, orphaned, missing, or ambiguous anchors.',
    'Report ambiguous, missing, stale, orphaned, blob, path, side, selected-text, and context-hash mismatches.',
    'Include the recorded comment ID and identity in every mismatch report.',
  );
  return `${lines.join('\n')}\n`;
}
