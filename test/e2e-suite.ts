/**
 * Pitxmail End-to-End System Test Suite
 * Validates production health, daily limits, deliverability guards, and APIs.
 */

const BASE_URL = process.env.PITXMAIL_URL || "https://mail.pitx.uk";
const SESSION_TOKEN = process.env.PITXMAIL_SESSION || "pm_sess_d7021b4e14884d4099ba7cf16d9fa6d4";

async function runTests() {
  console.log(`\n======================================================`);
  console.log(`🚀 Starting Pitxmail End-to-End System Test Suite`);
  console.log(`Target: ${BASE_URL}`);
  console.log(`======================================================\n`);

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    process.stdout.write(`• ${name.padEnd(55)} ... `);
    try {
      await fn();
      console.log(`\x1b[32mPASS\x1b[0m`);
      passed++;
    } catch (err: any) {
      console.log(`\x1b[31mFAIL\x1b[0m`);
      console.error(`  Error: ${err.message}`);
      failed++;
    }
  }

  // Test 1: Public Health & Version v1.0.0 Sync
  await test("GET /health (Edge worker responsive, v1.0.0 sync)", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.status !== "ok") throw new Error(`Unexpected status: ${data.status}`);
    if (data.version !== "1.0.0") throw new Error(`Expected version 1.0.0, got ${data.version}`);
    const versionHeader = res.headers.get("x-pitxmail-version");
    if (versionHeader !== "1.0.0") throw new Error(`Expected X-Pitxmail-Version: 1.0.0 header, got ${versionHeader}`);
  });

  // Test 2: Live Statistics, Resend 99 Quota & Open Rate
  await test("GET /api/v1/stats (Resend limit is 99, open rate metrics)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/stats`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.resendDailyLimit !== 99) {
      throw new Error(`Expected resendDailyLimit = 99, got ${data.resendDailyLimit}`);
    }
    if (typeof data.openedCount !== "number" || typeof data.openRate !== "string") {
      throw new Error(`Expected openedCount (number) and openRate (string), got ${data.openedCount}, ${data.openRate}`);
    }
    if (!Array.isArray(data.series) || data.series.length === 0) {
      throw new Error("Missing or empty 14-day delivery series");
    }
  });

  // Test 3: Suppression List API
  await test("GET /api/v1/suppressions (Verify suppressed accounts)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/suppressions`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const emails = (data.data || []).map((s: any) => s.email.toLowerCase());
    if (!emails.includes("ftaylor1@pitacs.com") || !emails.includes("r.pullen@pitacs.com")) {
      throw new Error(`Expected ftaylor1 and r.pullen in suppressions list, got: ${emails.join(", ")}`);
    }
  });

  // Test 4: Pre-Flight Suppression Guard (Zero-Leakage Protection)
  await test("POST /api/v1/emails (Halt suppressed recipient with 422)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SESSION_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "Pitacs Orders <orders@pitx.uk>",
        to: ["ftaylor1@pitacs.com"],
        subject: "Automated Guard Test",
        text: "This message must be halted at the edge.",
      }),
    });
    if (res.status !== 422) {
      throw new Error(`Expected HTTP 422 Unprocessable Entity, got HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data.error || !data.error.includes("suppressed")) {
      throw new Error(`Unexpected error message: ${JSON.stringify(data)}`);
    }
  });

  // Test 5: Server-Side Email Search
  await test("GET /api/v1/emails?q=samuel (Server-side search)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/emails?q=samuel&limit=10`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.count === 0) throw new Error("Expected search results for 'samuel'");
  });

  // Test 6: Domains List
  await test("GET /api/v1/domains (Verified sending domains)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/domains`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.domains) && !Array.isArray(data.data)) {
      throw new Error("Invalid domains response format");
    }
  });

  // Test 7: Batch Email Dispatch (Resend-compatible batch endpoint)
  let testBatchId: string | null = null;
  await test("POST /api/v1/emails/batch (Multi-item dispatch)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/emails/batch`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SESSION_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        {
          from: "Pitacs Orders <orders@pitacs.pitx.uk>",
          to: ["delivered@resend.dev"],
          subject: "E2E Batch Item 1",
          html: "<p>Batch email payload 1 for testing</p>",
        },
        {
          from: "Pitacs Orders <orders@pitacs.pitx.uk>",
          to: ["delivered@resend.dev"],
          subject: "E2E Batch Item 2",
          html: "<p>Batch email payload 2 for testing</p>",
        },
      ]),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const data = await res.json();
    if (!Array.isArray(data.data) || data.data.length !== 2) {
      throw new Error(`Expected data array with 2 items, got: ${JSON.stringify(data)}`);
    }
    if (!data.data[0].id) {
      throw new Error("Missing ID in batch response item 1");
    }
    testBatchId = data.data[0].id;
  });

  // Test 8: Public Open Tracking Pixel (Read Receipt)
  await test("GET /api/v1/track/open/:id (Transparent 1x1 GIF & opened_at)", async () => {
    if (!testBatchId) throw new Error("Skipped: no batch ID from Test 7");
    const pixelRes = await fetch(`${BASE_URL}/api/v1/track/open/${testBatchId}.png`);
    if (!pixelRes.ok) throw new Error(`Pixel HTTP ${pixelRes.status}`);
    const contentType = pixelRes.headers.get("content-type") || "";
    if (!contentType.includes("image/gif")) {
      throw new Error(`Expected Content-Type image/gif, got ${contentType}`);
    }

    // Verify opened_at updated in D1
    const detailRes = await fetch(`${BASE_URL}/api/v1/emails/${testBatchId}`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!detailRes.ok) throw new Error(`Detail HTTP ${detailRes.status}`);
    const detailData = await detailRes.json();
    if (!detailData.message || typeof detailData.message.openedAt !== "number") {
      throw new Error(`Expected openedAt timestamp number, got: ${JSON.stringify(detailData.message?.openedAt)}`);
    }
  });

  // Test 9: Pre-Flight Suppression Check API
  await test("GET /api/v1/suppressions/check (Pre-flight suppression check)", async () => {
    // Check known suppressed address
    const supRes = await fetch(`${BASE_URL}/api/v1/suppressions/check?email=ftaylor1@pitacs.com`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!supRes.ok) throw new Error(`HTTP ${supRes.status}`);
    const supData = await supRes.json();
    if (supData.suppressed !== true) {
      throw new Error(`Expected ftaylor1@pitacs.com to be suppressed, got: ${JSON.stringify(supData)}`);
    }

    // Check clean address
    const cleanRes = await fetch(`${BASE_URL}/api/v1/suppressions/check?email=safe-clean-recipient@example.com`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!cleanRes.ok) throw new Error(`HTTP ${cleanRes.status}`);
    const cleanData = await cleanRes.json();
    if (cleanData.suppressed !== false) {
      throw new Error(`Expected safe recipient not suppressed, got: ${JSON.stringify(cleanData)}`);
    }
  });

  // Test 10: Filter Emails by Opened Read Receipts
  await test("GET /api/v1/emails?status=opened (Filter opened emails)", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/emails?status=opened&limit=5`, {
      headers: { Authorization: `Bearer ${SESSION_TOKEN}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.data) || data.data.length === 0) {
      throw new Error("Expected at least 1 opened email in filtered query");
    }
    for (const item of data.data) {
      if (typeof item.openedAt !== "number" || item.openedAt <= 0) {
        throw new Error(`Expected message ${item.id} to have valid openedAt, got: ${item.openedAt}`);
      }
    }
  });

  console.log(`\n======================================================`);
  console.log(`📊 Test Results: \x1b[32m${passed} Passed\x1b[0m, \x1b[31m${failed} Failed\x1b[0m`);
  console.log(`======================================================\n`);

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test runner encountered an unhandled exception:", err);
  process.exit(1);
});
