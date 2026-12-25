import AppKit

// Draws the "board tick" mark: two board columns and a third that finishes as a check.
// Run by scripts/make-icon.sh.
//   make-icon app <size> <out.png>       ink tile with the cream mark (app icon, Windows tray)
//   make-icon template <size> <out.png>  the mark alone in black on clear (macOS menu bar template)
//   make-icon ios <size> <out.png>       the app icon without its rounded tile (iOS rounds the corners itself)

let ink = NSColor(srgbRed: 0x1C / 255.0, green: 0x1C / 255.0, blue: 0x1C / 255.0, alpha: 1)
let cream = NSColor(srgbRed: 0xEF / 255.0, green: 0xEE / 255.0, blue: 0xE5 / 255.0, alpha: 1)

// The mark lives on a 96-unit grid, y pointing down, so it matches assets/logo.svg exactly.
func drawMark(in box: NSRect, color: NSColor, weight: Double) {
  let unit = box.width / 96.0
  func point(_ x: Double, _ y: Double) -> NSPoint { NSPoint(x: box.minX + x * unit, y: box.minY + y * unit) }
  func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> NSRect { NSRect(x: box.minX + x * unit, y: box.minY + y * unit, width: w * unit, height: h * unit) }
  color.set()
  NSBezierPath(roundedRect: rect(20, 24, 13, 48), xRadius: 4 * unit, yRadius: 4 * unit).fill()
  NSBezierPath(roundedRect: rect(41, 24, 13, 30), xRadius: 4 * unit, yRadius: 4 * unit).fill()
  let tick = NSBezierPath()
  tick.move(to: point(61, 46))
  tick.line(to: point(68, 55))
  tick.line(to: point(79, 27))
  tick.lineWidth = weight * unit
  tick.lineCapStyle = .round
  tick.lineJoinStyle = .round
  tick.stroke()
}

func render(mode: String, size: Int) -> NSBitmapImageRep {
  let pixels = Double(size)
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: mode == "ios" ? 3 : 4,
                             hasAlpha: mode != "ios", isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32)!
  NSGraphicsContext.saveGraphicsState()
  let context = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.current = context
  // Flip so the drawing uses the SVG's y-down grid.
  let flip = NSAffineTransform()
  flip.translateX(by: 0, yBy: pixels)
  flip.scaleX(by: 1, yBy: -1)
  flip.concat()
  if mode == "template" {
    // Small sizes need a heavier stroke to stay legible next to other menu bar icons.
    drawMark(in: NSRect(x: 0, y: 0, width: pixels, height: pixels), color: .black, weight: size <= 32 ? 10 : 8)
  } else {
    // macOS app icons keep about 10% clear margin around the tile.
    let inset = size >= 128 && mode == "app" ? pixels * 0.1 : 0
    let tile = NSRect(x: inset, y: inset, width: pixels - inset * 2, height: pixels - inset * 2)
    ink.setFill()
    let radius = mode == "app" ? tile.width * 0.23 : 0
    NSBezierPath(roundedRect: tile, xRadius: radius, yRadius: radius).fill()
    drawMark(in: tile, color: cream, weight: size <= 32 ? 10 : 7.5)
  }
  NSGraphicsContext.restoreGraphicsState()
  return rep
}

let arguments = CommandLine.arguments
guard arguments.count == 4, let size = Int(arguments[2]), size > 0, ["app", "template", "ios"].contains(arguments[1]) else {
  FileHandle.standardError.write(Data("usage: make-icon app|template|ios <size> <out.png>\n".utf8))
  exit(2)
}
try! render(mode: arguments[1], size: size).representation(using: .png, properties: [:])!
  .write(to: URL(fileURLWithPath: arguments[3]))
