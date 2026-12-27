import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateStudyGoalProgress } from '../src/data/studyGoals.ts';

test('goal progress uses saved active seconds and caps completion at 100 percent', () => {
  assert.deepEqual(calculateStudyGoalProgress(1800, 3600), {
    activeDuration: 1800, targetDuration: 3600, ratio: 0.5, percent: 50,
    remainingDuration: 1800, complete: false,
  });
  assert.equal(calculateStudyGoalProgress(5000, 3600).percent, 100);
  assert.equal(calculateStudyGoalProgress(5000, 3600).remainingDuration, 0);
  assert.equal(calculateStudyGoalProgress(5000, 3600).complete, true);
});

test('goal progress rejects invalid targets and negative activity', () => {
  assert.throws(() => calculateStudyGoalProgress(10, 0));
  assert.throws(() => calculateStudyGoalProgress(-1, 10));
});
