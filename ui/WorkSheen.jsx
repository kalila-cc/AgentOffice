'use client';

import React, { memo } from 'react';

// Join the document timeline even when a card appears mid-sweep or motion is re-enabled.
function syncSweep({ currentTarget, animationName }) {
  if (animationName !== 'work-sweep') return;
  const sweep = currentTarget.getAnimations({ subtree: true }).find((a) => a.animationName === animationName);
  if (sweep) sweep.startTime = 0;
}

export const WorkSheen = memo(function WorkSheen({ memberId, task }) {
  const id = task?.reviewing ? task.reviewerId : task?.status === 'working' ? task.assigneeId : memberId;
  if (!id) return null;
  return <span className="work-sheen" aria-hidden="true" onAnimationStart={syncSweep} />;
});
