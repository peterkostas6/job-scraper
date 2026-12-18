import UserNotifications
import UIKit

// Runs for a moment when a job alert arrives (the push carries "mutable-content": 1 and a "logo"
// URL, from web/lib/apns.js). Downloads the bank's logo and attaches it, so it shows on the right
// of the alert. If anything fails or takes too long, the alert shows as it came, without a logo.
class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.content = content

        guard let link = request.content.userInfo["logo"] as? String, let url = URL(string: link) else {
            return contentHandler(content)
        }
        URLSession.shared.dataTask(with: url) { data, _, _ in
            if let data = data, let logo = UIImage(data: data), let attachment = Self.attachment(for: logo) {
                content.attachments = [attachment]
            }
            contentHandler(content)
        }.resume()
    }

    // Out of time: show the alert without the logo.
    override func serviceExtensionTimeWillExpire() {
        if let handler = contentHandler, let content = content { handler(content) }
    }

    // The logo filling a square on white (logos with see-through backgrounds stay readable).
    private static func attachment(for logo: UIImage) -> UNNotificationAttachment? {
        let side: CGFloat = 192
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: side, height: side))
            logo.draw(in: CGRect(x: 0, y: 0, width: side, height: side))
        }
        guard let png = image.pngData() else { return nil }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
        do {
            try png.write(to: file)
            return try UNNotificationAttachment(identifier: "logo", url: file, options: nil)
        } catch {
            return nil
        }
    }
}
