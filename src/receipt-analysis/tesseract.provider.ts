import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isReadable } from './receipt-score';
import {
  OcrUnavailableError,
  type OcrProvider,
  type OcrResult,
} from './ocr-provider';

const run = promisify(execFile);
const TIMEOUT_MS = 60_000;
/** Scanned PDFs: only the first pages hold the receipt. */
const MAX_PDF_PAGES = 2;

/**
 * Tesseract on our own server (installed in the Docker image with English
 * and Hindi data). PDFs use their text layer when they have one and are
 * rendered to images (poppler) only when they don't.
 */
export class TesseractOcrProvider implements OcrProvider {
  readonly name = 'tesseract';

  constructor(private readonly languages = 'eng+hin') {}

  async extract(file: Buffer, mimeType: string): Promise<OcrResult> {
    const dir = await mkdtemp(join(tmpdir(), 'staka-ocr-'));
    try {
      if (mimeType === 'application/pdf') {
        const pdf = join(dir, 'receipt.pdf');
        await writeFile(pdf, file);
        const layer = await this.exec('pdftotext', ['-layout', pdf, '-']);
        if (isReadable(layer)) return { text: layer, source: 'pdf-text' };

        await this.exec('pdftoppm', [
          '-png',
          '-r',
          '200',
          '-l',
          String(MAX_PDF_PAGES),
          pdf,
          join(dir, 'page'),
        ]);
        const pages = (await readdir(dir))
          .filter((name) => name.startsWith('page'))
          .sort();
        const texts: string[] = [];
        for (const page of pages) {
          texts.push(await this.ocr(join(dir, page)));
        }
        return { text: texts.join('\n'), source: 'ocr' };
      }

      const image = join(dir, 'receipt.img');
      await writeFile(image, file);
      return { text: await this.ocr(image), source: 'ocr' };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private ocr(path: string) {
    return this.exec('tesseract', [path, 'stdout', '-l', this.languages]);
  }

  private async exec(command: string, args: string[]) {
    try {
      const { stdout } = await run(command, args, {
        timeout: TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new OcrUnavailableError(`${command} is not installed`);
      }
      throw error;
    }
  }
}
