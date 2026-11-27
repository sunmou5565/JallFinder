interface MammothBrowserApi {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer },
    options?: { convertImage?: unknown },
  ): Promise<{ value: string; messages: Array<{ type: string; message: string }> }>;
  images: { dataUri: unknown };
}

interface Window {
  mammoth?: MammothBrowserApi;
}
