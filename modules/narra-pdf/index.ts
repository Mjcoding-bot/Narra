import { requireOptionalNativeModule } from 'expo';

type PDFModule = {
  readPage(uri: string, page: number): Promise<{ text: string; pageCount: number }>;
  close(): Promise<void>;
};

export const pdfModule = requireOptionalNativeModule<PDFModule>('NarraPdf');
