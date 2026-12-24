'use strict';

const PROGRESS_SOURCES = Object.freeze(['childsmath', 'loncapa']);
const SOURCE_NAMES = Object.freeze({ avenue: 'Brightspace', childsmath: 'Child’s Math', loncapa: 'LON-CAPA' });

// What the source reports right now. A user reopening a card records this, so the card stays open until it changes.
const progressKey = (card) => `${card.progressDone ?? ''}/${card.progressTotal ?? ''}|${card.submittedAt ?? ''}`;

// true or false when the source can tell, null when it cannot.
function isComplete(card) {
  if (PROGRESS_SOURCES.includes(card.source)) {
    const { progressDone: done, progressTotal: total } = card;
    return Number.isSafeInteger(done) && Number.isSafeInteger(total) && total > 0 && done >= 0 && done <= total
      ? done === total
      : null;
  }
  if (card.source === 'avenue') {
    if (card.submittedAt && Number.isFinite(Date.parse(card.submittedAt))) return true;
    if (card.submittedAt === null) return false;
  }
  return null;
}

// 'done', 'todo' or null for no change.
function autoDoneAction(card) {
  const complete = isComplete(card);
  if (complete === null) return null;
  if (card.status === 'todo' && complete) return card.reopenMark === progressKey(card) ? null : 'done';
  if (card.status === 'done' && card.doneBy === 'auto' && !complete) return 'todo';
  return null;
}

// Evaluate the current observation, rather than progress carried forward from earlier syncs.
function applyAutoDone(board, card, observation) {
  const complete = isComplete(observation);
  if (complete === null) return null;
  const action = autoDoneAction(card);
  if (!action || (action === 'done') !== complete) return null;
  return { card: board.setAutoStatus(card.id, action), change: action === 'done' ? 'finished' : 'reopened', automatic: true };
}

function sourceProgress(card) {
  if (card.source === 'avenue') return card.submittedAt ? 'Submitted on Brightspace' : '';
  const complete = isComplete(card);
  if (complete === null) return '';
  return complete ? `Complete on ${SOURCE_NAMES[card.source]}` : `${card.progressDone} of ${card.progressTotal} complete`;
}

module.exports = { isSourceComplete: isComplete, sourceProgress, autoDoneAction, applyAutoDone, progressKey, isComplete, SOURCE_NAMES };
