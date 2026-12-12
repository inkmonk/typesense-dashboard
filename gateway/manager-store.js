// The dashboard's own manager list, keyed by PIA's user `id`. PIA decides who gets in and who
// is an admin; this only records which of the other ops people are managers.
//
// shortcut: one JSON file, rewritten whole by a single process. Fine for tens of people; move to a
// database if there are ever thousands or a second gateway.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

function load(filePath) {
  if (!filePath) return []; // memory only (tests)
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error; // a damaged list must stop the service, not be overwritten with an empty one
  }
}

export function createManagerStore(filePath) {
  let people = new Map(load(filePath)); // PIA id -> { full_name, employee_id, manager, ... }

  // Disk first: a failed write leaves the list in memory as it was.
  function commit(change) {
    const next = new Map(people);
    change(next);
    if (filePath) {
      writeFileSync(`${filePath}.tmp`, JSON.stringify([...next]), { mode: 0o600 });
      renameSync(`${filePath}.tmp`, filePath);
    }
    people = next;
  }

  return {
    isManager: (id) => people.get(id)?.manager === true,
    list: () => [...people].map(([id, row]) => ({ id, ...row })),
    /** Remembers a non-admin ops person, so an admin can pick them by name. */
    see({ id, full_name = '', employee_id = '' }) {
      const row = people.get(id);
      if (row && row.full_name === full_name && row.employee_id === employee_id) return;
      commit((next) => next.set(id, { manager: false, ...row, full_name, employee_id }));
    },
    /** Admins need no row; dropping it also means a later demotion starts at read-only. */
    forget(id) {
      if (people.has(id)) commit((next) => next.delete(id));
    },
    /** False when this person has never signed in as a non-admin ops user. */
    setManager(id, manager, updatedBy) {
      const row = people.get(id);
      if (!row) return false;
      const updated_at = new Date().toISOString();
      commit((next) => next.set(id, { ...row, manager, updated_by: updatedBy, updated_at }));
      return true;
    },
  };
}
