import unittest

from app.verification import deduplicate_candidates, evaluate_rights_review, normalize_title


class VerificationEngineTests(unittest.TestCase):
    def test_normalizes_titles_for_matching(self):
        self.assertEqual(normalize_title("Amélie: The Movie!"), "amelie the movie")

    def test_deduplicates_only_same_source_identifier(self):
        records = [
            {"source": "internet_archive", "identifier": "abc", "title": "Film"},
            {"source": "internet_archive", "identifier": "abc", "title": "Film duplicate"},
            {"source": "other_catalogue", "identifier": "abc", "title": "Film"},
        ]
        result = deduplicate_candidates(records)
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0]["title"], "Film")

    def test_discovery_metadata_alone_never_verifies_rights(self):
        result = evaluate_rights_review({"license_text": "CC BY 4.0"})
        self.assertEqual(result["availability_status"], "no_verified_free_source")
        self.assertIn("rights_confirmed", result["missing_evidence"])

    def test_complete_item_specific_review_can_be_approved(self):
        evidence = {
            "reviewer": "reviewer-id",
            "rights_authority_evidence": "Rights-holder statement URL and case note",
            "license_text": "CC BY 4.0",
            "file_inspection_note": "Inspected the exact video file and its relationship to the license.",
            "reviewed_at": "2026-12-20T08:00:00+01:00",
            "rights_confirmed": True,
            "license_applies_to_file": True,
            "attribution_reviewed": True,
        }
        result = evaluate_rights_review(evidence)
        self.assertEqual(result["availability_status"], "free_verified")
        self.assertEqual(result["license_review_status"], "approved")

    def test_rejected_review_never_becomes_free_verified(self):
        evidence = {
            "reviewer": "reviewer-id",
            "rights_authority_evidence": "Uploader could not demonstrate authority",
            "license_text": "CC BY 4.0",
            "file_inspection_note": "Reviewed",
            "reviewed_at": "2026-12-20T08:00:00+01:00",
            "rights_confirmed": True,
            "license_applies_to_file": True,
            "attribution_reviewed": True,
            "rejected": True,
        }
        result = evaluate_rights_review(evidence)
        self.assertEqual(result["availability_status"], "no_verified_free_source")
        self.assertEqual(result["license_review_status"], "rejected")


if __name__ == "__main__":
    unittest.main()
