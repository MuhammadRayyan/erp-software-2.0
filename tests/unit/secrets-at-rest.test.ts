import assert from "node:assert/strict";
import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import test from "node:test";

const { sealSecret, openSecret, isSealedSecret, secretOwnerForBusiness } = await import("../../src/core/security/secret-box");

const ownerA = secretOwnerForBusiness("business-a");
const ownerB = secretOwnerForBusiness("business-b");

/** A value sealed the pre-v2 way (no owner binding), for compatibility checks. */
function sealV1(plaintext: string) {
  const key = Buffer.from(hkdfSync("sha256", process.env.BETTER_AUTH_SECRET!, "modern-erp", "stored-credentials:v1", 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return "enc:v1:" + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

test("stored credentials are encrypted, authenticated, bound to their owner and round-trip", () => {
  const sealed = sealSecret("smtp-p@ss word", ownerA)!;
  assert.ok(isSealedSecret(sealed));
  assert.ok(sealed.startsWith("enc:v2:"));
  assert.ok(!sealed.includes("smtp-p@ss"), "plaintext never appears in the stored value");
  assert.notEqual(sealSecret("smtp-p@ss word", ownerA), sealed, "a fresh IV per encryption");
  assert.equal(openSecret(sealed, ownerA), "smtp-p@ss word");
  assert.equal(openSecret(sealed, ownerB), null, "another business cannot open it");
});

// Changed with audit fix 4: sealing an already-sealed-looking value used to store it
// as-is, so a tenant could paste another tenant's stored value and have it decrypt.
test("text that looks sealed is treated as a password, never decrypted on someone else's behalf", () => {
  const otherTenantsBlob = sealV1("other-tenant-password");
  const pasted = sealSecret(otherTenantsBlob, ownerB)!;
  assert.notEqual(pasted, otherTenantsBlob, "re-encrypted, not stored as-is");
  assert.equal(openSecret(pasted, ownerB), otherTenantsBlob, "opens to the literal text, not the other tenant's password");
  const v2Blob = sealSecret("tenant-a-password", ownerA)!;
  assert.equal(openSecret(sealSecret(v2Blob, ownerB), ownerB), v2Blob);
});

test("v1 values still open; legacy plaintext still reads; empty stays empty; tampered or foreign values read as missing", () => {
  assert.equal(openSecret(sealV1("old-secret"), ownerA), "old-secret");
  assert.equal(openSecret("legacy-plain", ownerA), "legacy-plain");
  assert.equal(sealSecret("", ownerA), null);
  assert.equal(sealSecret(null, ownerA), null);
  assert.equal(openSecret(null, ownerA), null);
  assert.throws(() => sealSecret("x", ""), /owner/);

  const sealed = sealSecret("secret", ownerA)!;
  const raw = Buffer.from(sealed.slice("enc:v2:".length), "base64");
  raw[raw.length - 1] ^= 0xff;
  assert.equal(openSecret("enc:v2:" + raw.toString("base64"), ownerA), null, "GCM tag rejects tampering");
  assert.equal(openSecret("enc:v1:" + sealed.slice("enc:v2:".length), ownerA), null, "a v2 value relabelled v1 does not open without its owner");

  const original = process.env.BETTER_AUTH_SECRET;
  process.env.BETTER_AUTH_SECRET = "a-completely-different-secret-of-sufficient-length-123";
  try {
    assert.equal(openSecret(sealed, ownerA), null, "a value sealed under another secret cannot be opened");
  } finally {
    process.env.BETTER_AUTH_SECRET = original;
  }
  assert.equal(openSecret(sealed, ownerA), "secret");
});
