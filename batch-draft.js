"use strict";

const batchDraftDB = new Promise((resolve, reject) => {
  const request = indexedDB.open("lasu-animation-drafts", 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("drafts");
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
