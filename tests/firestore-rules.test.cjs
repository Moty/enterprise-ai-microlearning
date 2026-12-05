/**
 * Firestore Security Rules integration tests for enterprise-ai-microlearning.
 * Run via:
 *   firebase emulators:exec --only firestore "node tests/firestore-rules.test.cjs"
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require('@firebase/rules-unit-testing');
const {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
} = require('firebase/firestore');

async function main() {
  const rulesPath = path.resolve(__dirname, '../firestore.rules');
  const testEnv = await initializeTestEnvironment({
    projectId: 'microlearning-rules-test',
    firestore: {
      rules: fs.readFileSync(rulesPath, 'utf8'),
    },
  });

  try {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'microlearning_jobs', 'job_composited'), {
        job_id: 'job_composited',
        status: 'composited',
        layout: '1080x1350',
        fps: 30,
        script: { topic: 'SAP M7021', persona_id: 'erp_functional_consultant', sections: [] },
        created_at: Timestamp.now(),
      });
      await setDoc(doc(db, 'microlearning_jobs', 'job_pending'), {
        job_id: 'job_pending',
        status: 'pending',
        layout: '1080x1350',
        fps: 30,
        script: { topic: 'Pending Job', persona_id: 'sap_architect', sections: [] },
        created_at: Timestamp.now(),
      });
      await setDoc(doc(db, 'analytics_telemetry', 'tel_1'), {
        job_id: 'job_composited',
        views_count: 10,
        completions_count: 8,
        avg_watch_time_sec: 45.2,
        hook_dropoff_rate: 12.5,
        retention_score: 84.0,
        recorded_at: Timestamp.now(),
      });
    });

    const anonDb = testEnv.unauthenticatedContext().firestore();
    const viewerDb = testEnv.authenticatedContext('viewer-1', { role: 'viewer' }).firestore();
    const smeDb = testEnv.authenticatedContext('sme-1', { role: 'sme' }).firestore();
    const adminDb = testEnv.authenticatedContext('admin-1', { role: 'admin' }).firestore();

    // 1. Anonymous users cannot read or write jobs or telemetry
    await assertFails(getDoc(doc(anonDb, 'microlearning_jobs', 'job_composited')));
    await assertFails(
      updateDoc(doc(anonDb, 'microlearning_jobs', 'job_composited'), { status: 'completed' })
    );
    await assertFails(getDoc(doc(anonDb, 'analytics_telemetry', 'tel_1')));
    await assertFails(
      setDoc(doc(anonDb, 'analytics_telemetry', 'tel_anon'), {
        job_id: 'job_composited',
        recorded_at: Timestamp.now(),
      })
    );

    // 2. Authenticated non-SME users cannot read/write jobs or read telemetry
    await assertFails(getDoc(doc(viewerDb, 'microlearning_jobs', 'job_composited')));
    await assertFails(
      updateDoc(doc(viewerDb, 'microlearning_jobs', 'job_composited'), {
        status: 'completed',
        reviewed_by: 'viewer-1',
        reviewed_at: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(viewerDb, 'analytics_telemetry', 'tel_1')));

    // 3. Authenticated non-SME users CAN create valid append-only telemetry, NOT update/delete
    await assertSucceeds(
      setDoc(doc(viewerDb, 'analytics_telemetry', 'tel_2'), {
        job_id: 'job_composited',
        views_count: 25,
        completions_count: 20,
        avg_watch_time_sec: 50.0,
        hook_dropoff_rate: 10.0,
        retention_score: 88.5,
        recorded_at: serverTimestamp(),
        user_id: 'viewer-1',
      })
    );
    // Reject spoofed user_id or oversized/invalid telemetry
    await assertFails(
      setDoc(doc(viewerDb, 'analytics_telemetry', 'tel_spoof'), {
        job_id: 'job_composited',
        recorded_at: serverTimestamp(),
        user_id: 'someone-else',
      })
    );
    await assertFails(updateDoc(doc(viewerDb, 'analytics_telemetry', 'tel_2'), { views_count: 99 }));
    await assertFails(deleteDoc(doc(adminDb, 'analytics_telemetry', 'tel_2')));

    // 4. SME & Admin can read jobs and telemetry
    await assertSucceeds(getDoc(doc(smeDb, 'microlearning_jobs', 'job_composited')));
    await assertSucceeds(getDoc(doc(adminDb, 'analytics_telemetry', 'tel_1')));

    // 5. SME cannot create or delete jobs, cannot modify non-review fields or spoof reviewed_by
    await assertFails(
      setDoc(doc(smeDb, 'microlearning_jobs', 'job_new'), {
        job_id: 'job_new',
        status: 'completed',
      })
    );
    await assertFails(deleteDoc(doc(adminDb, 'microlearning_jobs', 'job_composited')));
    await assertFails(
      updateDoc(doc(smeDb, 'microlearning_jobs', 'job_composited'), {
        status: 'completed',
        reviewed_by: 'other-sme',
        reviewed_at: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(smeDb, 'microlearning_jobs', 'job_composited'), {
        status: 'completed',
        reviewed_by: 'sme-1',
        reviewed_at: serverTimestamp(),
        output_file_path: '/tampered.mp4',
      })
    );
    // Cannot review a pending (uncomposited) job
    await assertFails(
      updateDoc(doc(smeDb, 'microlearning_jobs', 'job_pending'), {
        status: 'completed',
        reviewed_by: 'sme-1',
        reviewed_at: serverTimestamp(),
      })
    );

    // 6. Valid SME approval succeeds
    await assertSucceeds(
      updateDoc(doc(smeDb, 'microlearning_jobs', 'job_composited'), {
        status: 'completed',
        reviewed_by: 'sme-1',
        reviewed_at: serverTimestamp(),
        review_notes: 'Verified SAP M7021 steps',
      })
    );

    // 7. Unmapped collections denied
    await assertFails(getDoc(doc(adminDb, 'other_collection', 'doc1')));

    console.log('ALL enterprise-ai-microlearning Firestore rules assertions passed.');
  } finally {
    await testEnv.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
