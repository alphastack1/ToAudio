using System;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

class Ocr {
    static T Wait<T>(IAsyncOperation<T> operation) {
        var info = (IAsyncInfo)operation;
        while (info.Status == AsyncStatus.Started) Thread.Sleep(8);
        return operation.GetResults();
    }

    static void Read(string path) {
        using (var stream = new InMemoryRandomAccessStream()) {
            using (var writer = new DataWriter(stream)) {
                writer.WriteBytes(System.IO.File.ReadAllBytes(path));
                Wait<uint>(writer.StoreAsync());
                writer.DetachStream();
            }
            stream.Seek(0);
            var decoder = Wait<BitmapDecoder>(BitmapDecoder.CreateAsync(stream));
            using (var image = Wait<SoftwareBitmap>(decoder.GetSoftwareBitmapAsync())) {
                var engine = OcrEngine.TryCreateFromUserProfileLanguages();
                if (engine == null) throw new InvalidOperationException("Install a Windows OCR language pack.");
                var result = Wait<OcrResult>(engine.RecognizeAsync(image));
                foreach (var line in result.Lines) Console.WriteLine(line.Text);
            }
        }
    }

    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try { Read(args[0]); return 0; }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
