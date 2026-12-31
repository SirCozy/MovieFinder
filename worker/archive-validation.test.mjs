import test from "node:test";
import assert from "node:assert/strict";
import { inspectArchiveFeatureFilm, isArchiveFeatureFilmFile, parseArchiveRuntimeSeconds } from "./archive-validation.ts";

const base = {
  query: "Spider-Man: Homecoming",
  year: "2017",
  searchDoc: { title: "Spider-Man: Homecoming", year: "2017", mediatype: "movies", runtime: "133 minutes" },
  metadata: { metadata: { title: "Spider-Man: Homecoming", year: "2017", mediatype: "movies", runtime: "2:13:00", collection: ["feature_films"] }, files: [{ name: "video.mp4", format: "MPEG4", size: "150000000" }] },
};

test("accepts an exact-title, exact-year, movie-type feature-length record as a candidate", () => {
  const result = inspectArchiveFeatureFilm(base);
  assert.equal(result.accepted, true);
  assert.equal(result.runtime_seconds, 7980);
});

test("rejects title-word matches that are not the exact film title", () => {
  const result = inspectArchiveFeatureFilm({ ...base, searchDoc: { ...base.searchDoc, title: "Spider-Man Homecoming Review" } });
  assert.equal(result.accepted, false);
  assert.equal(result.reason_code, "archive_title_mismatch");
});

test("rejects interviews, reviews, clips, podcasts, VR and special features", () => {
  for (const description of ["A review of Spider-Man: Homecoming", "Interview with the cast", "VR experience", "Podcast episode", "Special features and deleted scenes", "Promotional clip"]) {
    const result = inspectArchiveFeatureFilm({ ...base, metadata: { ...base.metadata, metadata: { ...base.metadata.metadata, description } } });
    assert.equal(result.accepted, false, description);
    assert.equal(result.reason_code, "non_feature_film_content", description);
  }
});

test("rejects a trailer even when the title and year match", () => {
  const result = inspectArchiveFeatureFilm({ ...base, metadata: { ...base.metadata, metadata: { ...base.metadata.metadata, title: "Spider-Man: Homecoming Trailer" } } });
  assert.equal(result.accepted, false);
});

test("rejects records without verified feature-length runtime", () => {
  const result = inspectArchiveFeatureFilm({ ...base, metadata: { ...base.metadata, metadata: { ...base.metadata.metadata, runtime: "2 minutes" } } });
  assert.equal(result.accepted, false);
  assert.equal(result.reason_code, "feature_length_runtime_unverified");
});

test("rejects non-movie Internet Archive media types", () => {
  const result = inspectArchiveFeatureFilm({ ...base, metadata: { ...base.metadata, metadata: { ...base.metadata.metadata, mediatype: "audio" } } });
  assert.equal(result.accepted, false);
  assert.equal(result.reason_code, "archive_media_type_mismatch");
});

test("rejects metadata with a mismatched release year", () => {
  const result = inspectArchiveFeatureFilm({ ...base, metadata: { ...base.metadata, metadata: { ...base.metadata.metadata, year: "2018" } } });
  assert.equal(result.accepted, false);
  assert.equal(result.reason_code, "archive_year_mismatch");
});

test("parses Archive runtime formats conservatively", () => {
  assert.equal(parseArchiveRuntimeSeconds("2:13:00"), 7980);
  assert.equal(parseArchiveRuntimeSeconds("133 minutes"), 7980);
  assert.equal(parseArchiveRuntimeSeconds("2 hours"), 7200);
  assert.equal(parseArchiveRuntimeSeconds("2 minutes"), 120);
  assert.equal(parseArchiveRuntimeSeconds(""), null);
});

test("rejects trailer and special-feature filenames", () => {
  assert.equal(isArchiveFeatureFilmFile("Spider-Man.Homecoming.2017.1080p.mp4", "Spider-Man: Homecoming"), true);
  assert.equal(isArchiveFeatureFilmFile("video.mp4", "Spider-Man: Homecoming"), false);
  for (const filename of ["trailer.mp4", "interview.mp4", "behind_the_scenes.mp4", "commentary.webm", "deleted-scenes.mp4", "promo-clip.mp4"]) {
    assert.equal(isArchiveFeatureFilmFile(filename, "Spider-Man: Homecoming"), false, filename);
  }
});
