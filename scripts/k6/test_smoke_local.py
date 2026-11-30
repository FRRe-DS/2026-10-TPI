import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).with_name("smoke_local.py").resolve()
CAMPAIGN = SCRIPT.with_name("run_suite.py")


class SmokeLocalTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("k6"), "native k6 is unavailable")
    def test_run_without_app_credentials(self):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT)], capture_output=True, text=True, timeout=20,
            env={"PATH": os.environ["PATH"], "BASE_URL": "http://example.invalid"},
        )
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        self.assertIn("journey_completed", result.stdout)
        self.assertIn("Simulated journey verified: 4 requests; no real API or email.", result.stdout)

    @unittest.skipUnless(shutil.which("k6"), "native k6 is unavailable")
    def test_campaign_entrypoint_dispatches_to_smoke_without_touching_a_real_target(self):
        with TemporaryDirectory() as directory:
            result = subprocess.run(
                [sys.executable, "-B", str(CAMPAIGN), "--smoke"], cwd=directory,
                capture_output=True, text=True, timeout=20,
                env={"PATH": os.environ["PATH"], "BASE_URL": "http://example.invalid",
                     "K6_QR_TOKEN": "not-for-the-smoke"},
            )
            self.assertEqual((result.returncode, result.stderr), (0, ""))
            self.assertTrue(result.stdout.startswith("Local smoke only (simulated API; no M8 performance report).\n"))
            self.assertIn("Simulated journey verified: 4 requests; no real API or email.\n", result.stdout)
            self.assertNotIn("not-for-the-smoke", result.stdout)
            self.assertEqual(list(Path(directory).iterdir()), [])
