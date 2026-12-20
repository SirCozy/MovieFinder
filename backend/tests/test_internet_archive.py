import unittest

from app.providers.internet_archive import _license_candidate, _safe_video_files


class InternetArchiveRightsFilterTests(unittest.TestCase):
    def test_accepts_allowlisted_license_metadata(self):
        self.assertTrue(
            _license_candidate("https://creativecommons.org/licenses/by/4.0/")
        )
        self.assertTrue(
            _license_candidate("https://creativecommons.org/publicdomain/zero/1.0/")
        )

    def test_rejects_missing_or_unapproved_license_metadata(self):
        self.assertFalse(_license_candidate(""))
        self.assertFalse(_license_candidate("All rights reserved"))
        self.assertFalse(
            _license_candidate("https://creativecommons.org/licenses/by-nc/4.0/")
        )

    def test_only_returns_supported_video_formats(self):
        files = [
            {"name": "movie.mp4", "format": "MPEG4", "size": "1000"},
            {"name": "poster.jpg", "format": "JPEG", "size": "200"},
            {"name": "private.mp4", "format": "MPEG4", "private": "true"},
        ]
        result = _safe_video_files("sample-item", files)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["name"], "movie.mp4")
        self.assertEqual(result[0]["size_bytes"], 1000)
        self.assertEqual(
            result[0]["download_url"],
            "https://archive.org/download/sample-item/movie.mp4",
        )


if __name__ == "__main__":
    unittest.main()
