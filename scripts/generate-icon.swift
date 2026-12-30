import Cocoa
import CoreGraphics

let size: CGFloat = 1024
let width = Int(size)
let height = Int(size)

let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: width * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Failed to create CGContext\n", stderr)
    exit(1)
}

ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))

// macOS Big Sur / Sequoia standard app icon inset & rounded squircle
let margin: CGFloat = 96
let iconRect = CGRect(x: margin, y: margin, width: size - margin * 2, height: size - margin * 2)
let cornerRadius: CGFloat = 188

let roundedPath = CGPath(
    roundedRect: iconRect,
    cornerWidth: cornerRadius,
    cornerHeight: cornerRadius,
    transform: nil
)

// Subtle outer drop shadow for depth inside macOS icon canvas
ctx.saveGState()
ctx.setShadow(
    offset: CGSize(width: 0, height: -18),
    blur: 36,
    color: CGColor(red: 0.05, green: 0.09, blue: 0.13, alpha: 0.32)
)
ctx.setFillColor(CGColor(red: 0.13, green: 0.24, blue: 0.32, alpha: 1.0))
ctx.addPath(roundedPath)
ctx.fillPath()
ctx.restoreGState()

// Clip to rounded square & fill deep Indigo-Ink gradient
ctx.saveGState()
ctx.addPath(roundedPath)
ctx.clip()

let bgColors = [
    CGColor(red: 0.18, green: 0.33, blue: 0.43, alpha: 1.0), // Top: refined slate indigo (#2E546E)
    CGColor(red: 0.11, green: 0.21, blue: 0.29, alpha: 1.0), // Mid: deep inkwell blue (#1C354A)
    CGColor(red: 0.08, green: 0.15, blue: 0.21, alpha: 1.0), // Bottom: pine ink (#142636)
] as CFArray
if let grad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0.0, 0.52, 1.0]) {
    ctx.drawLinearGradient(
        grad,
        start: CGPoint(x: size / 2, y: iconRect.maxY),
        end: CGPoint(x: size / 2, y: iconRect.minY),
        options: []
    )
}

// Soft top atmospheric sheen (smooth radial, zero inner-edge artifact)
let sheenColors = [
    CGColor(red: 0.96, green: 0.94, blue: 0.89, alpha: 0.11),
    CGColor(red: 0.96, green: 0.94, blue: 0.89, alpha: 0.0),
] as CFArray
if let sheen = CGGradient(colorsSpace: colorSpace, colors: sheenColors, locations: [0.0, 1.0]) {
    ctx.drawRadialGradient(
        sheen,
        startCenter: CGPoint(x: size * 0.5, y: iconRect.maxY - 60),
        startRadius: 0,
        endCenter: CGPoint(x: size * 0.5, y: size * 0.55),
        endRadius: 520,
        options: []
    )
}

// Inner carved inkwell frame (warm parchment hairline)
let innerRect = iconRect.insetBy(dx: 56, dy: 56)
let innerPath = CGPath(
    roundedRect: innerRect,
    cornerWidth: 136,
    cornerHeight: 136,
    transform: nil
)
ctx.setStrokeColor(CGColor(red: 0.95, green: 0.92, blue: 0.84, alpha: 0.24))
ctx.setLineWidth(5)
ctx.addPath(innerPath)
ctx.strokePath()

// Draw optically centered Songti calligraphy character "砚" in warm parchment cream
let nsContext = NSGraphicsContext(cgContext: ctx, flipped: false)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = nsContext

let font = NSFont(name: "Songti SC Bold", size: 460)
    ?? NSFont(name: "STSongti-SC-Bold", size: 460)
    ?? NSFont(name: "STSong", size: 460)
    ?? NSFont.systemFont(ofSize: 440, weight: .semibold)

let textColor = NSColor(calibratedRed: 0.97, green: 0.94, blue: 0.88, alpha: 1.0)
let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: textColor,
]
let charStr = NSAttributedString(string: "砚", attributes: attrs)
let ctLine = CTLineCreateWithAttributedString(charStr)
ctx.saveGState()
ctx.textMatrix = .identity
ctx.textPosition = .zero
let glyphBounds = CTLineGetImageBounds(ctLine, ctx)
// Optically center the actual inked glyph bounding box inside iconRect
let drawX = iconRect.midX - (glyphBounds.origin.x + glyphBounds.width / 2.0)
let drawY = iconRect.midY - (glyphBounds.origin.y + glyphBounds.height / 2.0) + 6
ctx.setShadow(
    offset: CGSize(width: 0, height: -8),
    blur: 18,
    color: CGColor(red: 0.04, green: 0.08, blue: 0.12, alpha: 0.45)
)
ctx.textPosition = CGPoint(x: drawX, y: drawY)
CTLineDraw(ctLine, ctx)
ctx.restoreGState()

// Small traditional cinnabar vermilion seal square in bottom-right corner
let sealSize: CGFloat = 88
let sealRect = CGRect(x: innerRect.maxX - sealSize - 38, y: innerRect.minY + 38, width: sealSize, height: sealSize)
let sealPath = NSBezierPath(roundedRect: sealRect, xRadius: 18, yRadius: 18)
NSColor(calibratedRed: 0.75, green: 0.28, blue: 0.22, alpha: 0.95).setFill()
sealPath.fill()

let sealFont = NSFont(name: "Songti SC Bold", size: 54)
    ?? NSFont(name: "STSong", size: 54)
    ?? NSFont.systemFont(ofSize: 50, weight: .bold)
let sealAttrs: [NSAttributedString.Key: Any] = [
    .font: sealFont,
    .foregroundColor: NSColor(calibratedRed: 0.98, green: 0.95, blue: 0.90, alpha: 1.0),
]
let sealChar = NSAttributedString(string: "墨", attributes: sealAttrs)
let sealLine = CTLineCreateWithAttributedString(sealChar)
ctx.saveGState()
ctx.textMatrix = .identity
ctx.textPosition = .zero
let sealBounds = CTLineGetImageBounds(sealLine, ctx)
ctx.textPosition = CGPoint(
    x: sealRect.midX - (sealBounds.origin.x + sealBounds.width / 2.0),
    y: sealRect.midY - (sealBounds.origin.y + sealBounds.height / 2.0)
)
CTLineDraw(sealLine, ctx)
ctx.restoreGState()

NSGraphicsContext.restoreGraphicsState()
ctx.restoreGState()

// Crisp subtle glass edge stroke on outer squircle
ctx.setStrokeColor(CGColor(red: 1.0, green: 0.98, blue: 0.93, alpha: 0.22))
ctx.setLineWidth(4)
ctx.addPath(roundedPath)
ctx.strokePath()

guard let cgImage = ctx.makeImage() else {
    fputs("Failed to make CGImage\n", stderr)
    exit(1)
}

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "app-icon.png"
let rep = NSBitmapImageRep(cgImage: cgImage)
guard let pngData = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
}

try pngData.write(to: URL(fileURLWithPath: outPath))
print("Generated icon at \(outPath)")
