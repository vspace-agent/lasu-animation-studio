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
  return batchDraftOperation("readwrite", store => store.put(draft, "active"));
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
      const request = tx.objectStore("submissions").add(record);
      tx.objectStore("drafts").delete("active");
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
