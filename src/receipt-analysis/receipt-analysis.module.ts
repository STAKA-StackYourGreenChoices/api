import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ReceiptStorageService } from '../ownership/receipt-storage.service';
import { AnalysisQueue } from './analysis-queue';
import { NoOcrProvider, OCR_PROVIDER } from './ocr-provider';
import { ReceiptAnalysisService } from './receipt-analysis.service';
import { TesseractOcrProvider } from './tesseract.provider';

/** OCR_DRIVER=tesseract (default) or none; OCR_LANGUAGES defaults to eng+hin. */
@Global()
@Module({
  providers: [
    AnalysisQueue,
    ReceiptStorageService,
    {
      provide: OCR_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('OCR_DRIVER') === 'none'
          ? new NoOcrProvider()
          : new TesseractOcrProvider(
              config.get<string>('OCR_LANGUAGES') ?? 'eng+hin',
            ),
    },
    ReceiptAnalysisService,
  ],
  exports: [ReceiptAnalysisService, AnalysisQueue],
})
export class ReceiptAnalysisModule {}
