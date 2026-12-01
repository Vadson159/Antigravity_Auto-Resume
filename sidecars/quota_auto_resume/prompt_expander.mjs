// Prompt template expansion and Graceful Checkpoint handoff formatting.
// Shared between the Node scheduler (resume_scheduler.mjs) and the sidebar UI live preview
// via buildPromptExpanderScript() so preview and execution never drift.

import { formatDurationShort } from './widget_shared.mjs';

/**
 * @typedef {Object} HandoffCheckpoint
 * @property {string} [conversationId]
 * @property {string} [done]
 * @property {string} [nextStep]
 * @property {string[]} [files]
 * @property {number} [savedAtMs]
 */

/**
 * @typedef {Object} PromptExpandContext
 * @property {string} [lastUserInput]
 * @property {string} [title]
 * @property {string} [modelName]
 * @property {string} [quotaGroup]
 * @property {string} [quotaGroupShort]
 * @property {string} [blockingWindow]
 * @property {string} [loopMode]
 * @property {number} [cyclesCompleted]
 * @property {number} [maxCycles]
 * @property {number} [pauseDurationMs]
 * @property {number} [nowMs]
 * @property {number} [armedAtMs]
 * @property {string} [branch]
 * @property {Array<{ branch?: string }>} [gitBaseline]
 * @property {HandoffCheckpoint | string | null} [handoff]
 * @property {string} [language]
 */

/**
 * Formats a Graceful Checkpoint handoff object (or string) into a concise inline summary.
 * Must remain self-contained for browser serialization.
 * @param {HandoffCheckpoint | string | null | undefined} handoff
 * @param {string} [lang='en']
 * @returns {string}
 */
export function formatHandoff(handoff, lang = 'en') {
  if (!handoff) return '';
  if (typeof handoff === 'string') return handoff.trim();
  if (typeof handoff !== 'object') return '';

  const isRu = lang === 'ru';
  const done = String(handoff.done || '').replace(/\s+/g, ' ').trim();
  const nextStep = String(handoff.nextStep || '').replace(/\s+/g, ' ').trim();
  const files = Array.isArray(handoff.files)
    ? handoff.files.map(f => String(f || '').trim()).filter(Boolean)
    : [];

  const parts = [];
  if (done) parts.push((isRu ? 'Сделано: ' : 'Done: ') + done);
  if (nextStep) parts.push((isRu ? 'Следующий шаг: ' : 'Next: ') + nextStep);
  if (files.length) parts.push((isRu ? 'Файлы: ' : 'Files: ') + files.join(', '));
  return parts.join(' | ');
}

/**
 * Expands resume prompt template variables ({lastTask}, {title}, {model}, {group},
 * {window}, {cycle}, {pauseDuration}, {branch}, {remainingCycles}, {handoff}).
 * Must remain self-contained (relying only on formatDurationShort and formatHandoff).
 * @param {string} template
 * @param {PromptExpandContext} [context={}]
 * @returns {string}
 */
export function expandResumePrompt(template, context = {}) {
  const raw = String(template || '').trim();
  if (!raw) return 'Continue from where you left off.';

  const lang = context.language === 'ru' ? 'ru' : 'en';
  const lastTask = String(context.lastUserInput || '').trim() || String(context.title || '').trim() || 'the current task';
  const completedBefore = Math.max(0, Math.floor(Number(context.cyclesCompleted) || 0));
  const currentCycle = completedBefore + 1;
  const maxCycles = context.loopMode === 'until_done'
    ? Math.max(1, Math.floor(Number(context.maxCycles) || 3))
    : 1;
  const remainingCycles = Math.max(0, maxCycles - currentCycle);
  const pauseMs = Number.isFinite(Number(context.pauseDurationMs))
    ? Math.max(0, Number(context.pauseDurationMs))
    : (Number.isFinite(Number(context.nowMs)) && Number.isFinite(Number(context.armedAtMs))
        ? Math.max(0, Number(context.nowMs) - Number(context.armedAtMs))
        : 0);
  const pauseDuration = formatDurationShort(pauseMs, lang);
  const branch = String(
    context.branch ||
    (Array.isArray(context.gitBaseline) ? context.gitBaseline[0]?.branch : '') ||
    '',
  ).trim();
  const handoff = formatHandoff(context.handoff, lang);

  /** @type {Record<string, string>} */
  const replacements = {
    lasttask: lastTask,
    title: String(context.title || '').trim(),
    model: String(context.modelName || '').trim(),
    group: String(context.quotaGroupShort || context.quotaGroup || '').trim(),
    window: String(context.blockingWindow || '').trim(),
    cycle: String(currentCycle),
    pauseduration: pauseDuration,
    branch,
    remainingcycles: String(remainingCycles),
    handoff,
  };

  const expanded = raw
    .replace(
      /\{(lastTask|title|model|group|window|cycle|pauseDuration|branch|remainingCycles|handoff)\}/gi,
      (_, key) => replacements[key.toLowerCase()] ?? '',
    )
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return expanded || 'Continue from where you left off.';
}

/**
 * Serializes formatHandoff and expandResumePrompt into a self-contained JS snippet
 * for the sidebar panel's live prompt preview (expects formatDurationShort in scope).
 * @returns {string}
 */
export function buildPromptExpanderScript() {
  return [formatHandoff, expandResumePrompt].map(fn => fn.toString()).join('\n');
}
