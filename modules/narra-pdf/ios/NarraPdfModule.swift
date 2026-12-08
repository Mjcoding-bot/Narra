import ExpoModulesCore
import Foundation
import PDFKit

public final class NarraPdfModule: Module {
  private let reader = PDFPageReader()

  public func definition() -> ModuleDefinition {
    Name("NarraPdf")

    AsyncFunction("readPage") { [reader = self.reader] (uri: String, page: Int) -> [String: Any] in
      try reader.read(uri: uri, page: page)
    }.runOnQueue(reader.queue)

    AsyncFunction("close") { [reader = self.reader] in
      reader.clear()
    }.runOnQueue(reader.queue)
  }
}

private final class PDFPageReader {
  let queue = DispatchQueue(label: "com.narra.pdf", qos: .userInitiated)
  private var document: PDFDocument?
  private var documentURL: URL?

  func read(uri: String, page: Int) throws -> [String: Any] {
    try autoreleasepool {
      let store = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("books").resolvingSymlinksInPath().standardizedFileURL
      guard let requestedURL = URL(string: uri), requestedURL.isFileURL else {
        throw InvalidPDFException()
      }
      let url = requestedURL.resolvingSymlinksInPath().standardizedFileURL
      guard url.deletingLastPathComponent().path == store.path,
            url.pathExtension.lowercased() == "pdf",
            FileManager.default.fileExists(atPath: url.path) else {
        throw InvalidPDFException()
      }

      if documentURL != url {
        document = PDFDocument(url: url)
        documentURL = document != nil ? url : nil
      }
      guard let document else { throw InvalidPDFException() }
      guard !document.isLocked else { throw LockedPDFException() }
      guard page >= 0, page < document.pageCount, let pdfPage = document.page(at: page) else {
        throw MissingPageException()
      }

      return [
        "text": pdfPage.string ?? "",
        "pageCount": document.pageCount
      ]
    }
  }

  func clear() {
    document = nil
    documentURL = nil
  }
}

private final class InvalidPDFException: Exception {
  override var reason: String { "This PDF could not be opened." }
}

private final class LockedPDFException: Exception {
  override var reason: String { "This PDF is password protected." }
}

private final class MissingPageException: Exception {
  override var reason: String { "This page could not be read." }
}
