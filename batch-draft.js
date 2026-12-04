"use strict";

const batchDraftDB = new Promise((resolve, reject) => {
  const request = indexedDB.open("lasu-animation-drafts", 2);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains("drafts")) {
      request.result.createObjectStore("drafts");
    }
    if (!request.result.objectStoreNames.contains("submissions")) {
      request.result.createObjectStore("submissions", {keyPath: "submission"});
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("Draft storage is blocked."));
});

async function batchDraftOperation(mode, operation) {
  const db = await batchDraftDB;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("drafts", mode);
    const request = operation(transaction.objectStore("drafts"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || new Error("Draft storage interrupted."));
    transaction.onerror = () => reject(transaction.error || request.error);
  });
}

function batchLoadDraft() {
  return batchDraftOperation("readonly", store => store.get("active"));
}

function batchWriteDraft(draft) {
  return batchRecoveryTransaction(["drafts", "submissions"], "readwrite", tx => {
    const request = tx.objectStore("submissions").get(draft.identity);
    request.onsuccess = () => {
      if (request.result) {
        tx.abort();
        return;
      }
      tx.objectStore("drafts").put(draft, "active");
    };
    return request;
  });
}

function batchDeleteDraft() {
  return batchDraftOperation("readwrite", store => store.delete("active"));
}

function batchNewSubmissionID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
}


function batchRecoveryTransaction(stores, mode, operation) {
  return batchDraftDB.then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    let request;
    try {
      request = operation(transaction);
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error ||
      new Error("Recovery transaction interrupted."));
    transaction.onerror = () => reject(transaction.error || request?.error);
  }));
}

function batchListRecoveries() {
  return batchRecoveryTransaction(["submissions"], "readonly",
    tx => tx.objectStore("submissions").getAll());
}

function batchGetRecovery(id) {
  return batchRecoveryTransaction(["submissions"], "readonly",
    tx => tx.objectStore("submissions").get(id));
}

function batchPutRecovery(record) {
  return batchRecoveryTransaction(["submissions"], "readwrite",
    tx => tx.objectStore("submissions").put(record));
}

function batchRemoveRecovery(id) {
  return batchRecoveryTransaction(["submissions"], "readwrite",
    tx => tx.objectStore("submissions").delete(id));
}

// Commit the recoverable submission before releasing the editing workspace.
// Both changes succeed together or neither is applied.
function batchTransferDraft(record) {
  return batchRecoveryTransaction(
    ["drafts", "submissions"], "readwrite", tx => {
      const store = tx.objectStore("submissions");
      const request = store.add(record);
      request.onsuccess = () => {
        const readback = store.get(record.submission);
        readback.onsuccess = () => {
          try {
            const saved = readback.result;
            if (!saved || saved.items.length !== record.items.length) {
              throw new Error("Submission readback failed.");
            }
            for (let index = 0; index < record.items.length; index++) {
              const expected = record.items[index].source;
              const actual = saved.items[index].source;
              if (!(actual.bytes instanceof ArrayBuffer) ||
                  expected.name !== actual.name ||
                  expected.type !== actual.type ||
                  expected.size !== actual.size) {
                throw new Error("Source metadata verification failed.");
              }
              const left = new Uint8Array(expected.bytes);
              const right = new Uint8Array(actual.bytes);
              if (!left.length || left.length !== right.length ||
                  left.some((byte, offset) => byte !== right[offset])) {
                throw new Error("Source byte verification failed.");
              }
            }
            const drafts = tx.objectStore("drafts");
            const active = drafts.get("active");
            active.onsuccess = () => {
              if (active.result?.identity === record.submission) {
                drafts.delete("active");
              }
            };
          } catch {
            tx.abort();
          }
        };
      };
      return request;
    }
  );
}

// Preserve an existing submission if migration is repeated after interruption.
function batchMigrateRecovery(record, removeDraft = false) {
  return batchRecoveryTransaction(
    ["drafts", "submissions"], "readwrite", tx => {
      const store = tx.objectStore("submissions");
      const request = store.get(record.submission);
      request.onsuccess = () => {
        if (!request.result) store.add(record);
        if (removeDraft) tx.objectStore("drafts").delete("active");
      };
      return request;
    }
  );
}
