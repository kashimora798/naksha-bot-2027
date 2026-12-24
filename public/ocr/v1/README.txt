Text recognition models, served from this site so scanning does not depend on any other server.

eng.traineddata.gz, hin.traineddata.gz
  From https://github.com/tesseract-ocr/tessdata_fast (Apache License 2.0), compressed with gzip.

When these files change, use a new folder (v2, ...) and update MODEL_FOLDER in src/lib/scan/ocr-engine.ts,
because browsers keep them for a year.
