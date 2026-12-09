export interface OcrResult {
  text: string;
  /** pdf-text: the PDF's own text layer; ocr: read from pixels. */
  source: 'pdf-text' | 'ocr';
}

/** Reads the text of a receipt image or PDF. */
export interface OcrProvider {
  readonly name: string;
  extract(file: Buffer, mimeType: string): Promise<OcrResult>;
}

export const OCR_PROVIDER = Symbol('OCR_PROVIDER');

export class OcrUnavailableError extends Error {
  constructor(message = "OCR isn't available on this server") {
    super(message);
  }
}

/** OCR_DRIVER=none: every analysis ends as FAILED; people check as before. */
export class NoOcrProvider implements OcrProvider {
  readonly name = 'none';
  extract(): Promise<OcrResult> {
    return Promise.reject(new OcrUnavailableError());
  }
}
