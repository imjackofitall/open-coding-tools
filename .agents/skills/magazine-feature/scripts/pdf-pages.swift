// Renders every page of a PDF to a PNG, so each page can be looked at as an image.
// Usage: swift pdf-pages.swift <file.pdf> <out-dir>
import AppKit
import PDFKit

let args = CommandLine.arguments
guard args.count == 3, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
  print("usage: swift pdf-pages.swift <file.pdf> <out-dir>")
  exit(2)
}
print("pages", doc.pageCount)
for i in 0..<doc.pageCount {
  let page = doc.page(at: i)!
  let box = page.bounds(for: .mediaBox)
  let image = page.thumbnail(of: NSSize(width: 1440, height: 1440 * box.height / box.width), for: .mediaBox)
  let png = NSBitmapImageRep(data: image.tiffRepresentation!)!.representation(using: .png, properties: [:])!
  let path = "\(args[2])/page-\(i + 1).png"
  try! png.write(to: URL(fileURLWithPath: path))
  print(path, Int(box.width), "x", Int(box.height), "pt")
}
