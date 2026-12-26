'use client';

import React, { memo } from 'react';

// Stagger by member, without restarting the CSS animation on progress updates.
export const WorkSheen = memo(function WorkSheen({ memberId, task }) {
  const id = task?.reviewing ? task.reviewerId : task?.status === 'working' ? task.assigneeId : memberId;
  if (!id) return null;
  const offset = (parseInt(id.slice(0, 4), 16) || 0) % 3400;
  return <span className="work-sheen" aria-hidden="true" style={{ '--sweep-delay': -offset + 'ms' }} />;
});
