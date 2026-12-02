// Hatstand Alerts: posts Hatstand's notifications from an app with no windows, so clicking one never
// brings a Hatstand window forward (macOS always activates the app that posted a notification).
// Usage: HatstandAlerts post '<json>'  with {id, title, body, sound, click, data}; a new post with the same id replaces it.
//        HatstandAlerts remove <id>  takes that notification away (the session has moved on).
// A click launches (or wakes) this app; it writes `data` to the `click` file Hatstand watches, then quits.
import AppKit
import UserNotifications

final class Alerts: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        // Set before launch finishes, or the click that launched the app is never delivered.
        UNUserNotificationCenter.current().delegate = self
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if args.count == 3 && args[1] == "post" {
            post(args[2])
        } else if args.count == 3 && args[1] == "remove" {
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [args[2]])
            // The removal is applied asynchronously; give it a moment before quitting.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }
        } else {
            // Launched for a click: the response arrives right after launch.
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) { exit(0) }
        }
    }

    private func post(_ json: String) {
        guard
            let value = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
            let title = value["title"] as? String,
            let click = value["click"] as? String,
            let data = value["data"] as? String
        else { exit(2) }
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { allowed, _ in
            guard allowed else { exit(1) }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = value["body"] as? String ?? ""
            content.userInfo = ["click": click, "data": data]
            if value["sound"] as? Bool == true { content.sound = .default }
            let request = UNNotificationRequest(identifier: value["id"] as? String ?? UUID().uuidString, content: content, trigger: nil)
            center.add(request) { error in exit(error == nil ? 0 : 1) }
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completion: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let click = info["click"] as? String, let data = info["data"] as? String {
            try? data.write(toFile: click, atomically: true, encoding: .utf8)
        }
        completion()
        exit(0)
    }
}

let alerts = Alerts()
NSApplication.shared.delegate = alerts
NSApplication.shared.run()
