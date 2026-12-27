'use strict';

const latest = (db) => db?.prepare('SELECT max(rowid) AS last FROM reports').get().last ?? 0;

// Start at the current end, not the oldest unread report. One cursor covers all
// projects, including background tabs, without opening any Codex sessions.
function completionFeed(initialDb) {
  let cursor = latest(initialDb);
  return (db) => {
    const through = latest(db);
    if (through <= cursor) return [];
    // Select r.* so an older read-only database also works before the first
    // write-side migration. Its reports have no explicit completion flag.
    const rows = db.prepare(`
      SELECT r.*, p.name AS projectName, m.name AS ownerName
      FROM reports r JOIN projects p ON p.id=r.projectId AND p.leadId=r.fromId
      JOIN members m ON m.id=p.leadId AND m.projectId=p.id AND m.kind='project'
      WHERE r.rowid>? AND r.rowid<=? AND r.toId IS NULL AND p.archived=0
      ORDER BY r.rowid
    `).all(cursor, through);
    cursor = through;
    return rows.filter((r) => r.completed === 1);
  };
}

function createNotification(options) {
  const { Notification } = require('electron');
  if (Notification.isSupported()) return new Notification(options);
}

module.exports = { completionFeed, createNotification };
