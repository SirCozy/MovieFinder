import unittest

from app.analytics import validate_usage_event


class AnalyticsValidationTests(unittest.TestCase):
    def test_accepts_allowlisted_event(self):
        self.assertEqual(
            validate_usage_event("movie_search", "123e4567-e89b-12d3-a456-426614174000")[0],
            "movie_search",
        )

    def test_rejects_unknown_event(self):
        with self.assertRaises(ValueError):
            validate_usage_event("collect_password", None)

    def test_rejects_malformed_session_id(self):
        with self.assertRaises(ValueError):
            validate_usage_event("page_view", "not-a-session")


if __name__ == "__main__":
    unittest.main()
