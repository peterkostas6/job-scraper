import UIKit
import Capacitor
import StoreKit
import WidgetKit
import UserNotifications

// The app's bottom tab bar is Apple's own UITabBar (system look, haptics, accessibility), laid
// over the web view. The site decides what each tab does: a tap is sent to the page as a
// "tabTap" event (index 0-4, same order as the site's .tabbar), and the page tells the bar which
// tab is selected and whether it should show at all (it's hidden during onboarding). Since 1.0.2
// the page also sets the tabs themselves (setTabs): free users get a coral Pro tab, Pro users New.

class MainViewController: CAPBridgeViewController, UITabBarDelegate {
    let tabBar = UITabBar()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativeTabsPlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let navy = UIColor(red: 20 / 255, green: 33 / 255, blue: 61 / 255, alpha: 1)
        let cream = UIColor(red: 244 / 255, green: 237 / 255, blue: 224 / 255, alpha: 1)
        let coral = UIColor(red: 1, green: 107 / 255, blue: 91 / 255, alpha: 1)

        let look = UITabBarAppearance()
        look.configureWithDefaultBackground()
        look.backgroundColor = navy.withAlphaComponent(0.9)
        for layout in [look.stackedLayoutAppearance, look.inlineLayoutAppearance, look.compactInlineLayoutAppearance] {
            layout.normal.iconColor = cream.withAlphaComponent(0.6)
            layout.normal.titleTextAttributes = [.foregroundColor: cream.withAlphaComponent(0.6)]
            layout.selected.iconColor = coral
            layout.selected.titleTextAttributes = [.foregroundColor: coral]
        }
        tabBar.standardAppearance = look
        tabBar.scrollEdgeAppearance = look
        tabBar.tintColor = coral
        tabBar.overrideUserInterfaceStyle = .dark

        let tabs: [(String, String, String)] = [
            ("Jobs", "briefcase", "briefcase.fill"),
            ("My Preferences", "slider.horizontal.3", "slider.horizontal.3"),
            ("Saved", "bookmark", "bookmark.fill"),
            ("Request", "building.2", "building.2.fill"),
            ("Settings", "gearshape", "gearshape.fill"),
        ]
        tabBar.items = tabs.enumerated().map { i, t in
            UITabBarItem(title: t.0, image: UIImage(systemName: t.1), selectedImage: UIImage(systemName: t.2)).withTag(i)
        }
        tabBar.delegate = self
        tabBar.isHidden = true // the page shows it once it's on a screen with tabs

        tabBar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(tabBar)
        NSLayoutConstraint.activate([
            tabBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tabBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tabBar.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        UISelectionFeedbackGenerator().selectionChanged()
        NativeTabsPlugin.current?.notifyListeners("tabTap", data: ["index": item.tag])
    }
}

private extension UITabBarItem {
    func withTag(_ tag: Int) -> UITabBarItem { self.tag = tag; return self }
}

@objc(NativeTabsPlugin)
public class NativeTabsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeTabsPlugin"
    public let jsName = "NativeTabs"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setVisible", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "select", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEnabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestReview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWidgetToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTabs", returnType: CAPPluginReturnPromise),
    ]
    static weak var current: NativeTabsPlugin?

    override public func load() { NativeTabsPlugin.current = self }

    private var bar: UITabBar? { (bridge?.viewController as? MainViewController)?.tabBar }

    @objc func setVisible(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? true
        DispatchQueue.main.async {
            guard let bar = self.bar else { return call.resolve(["height": 0]) }
            // Slide and fade, like a system tab bar giving way to a sheet.
            let away = CGAffineTransform(translationX: 0, y: bar.frame.height * 0.35)
            if visible {
                if bar.isHidden { bar.alpha = 0; bar.transform = away; bar.isHidden = false }
                UIView.animate(withDuration: 0.28, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
                    bar.alpha = 1; bar.transform = .identity
                }
            } else if !bar.isHidden {
                UIView.animate(withDuration: 0.2, delay: 0, options: [.curveEaseIn, .beginFromCurrentState], animations: {
                    bar.alpha = 0; bar.transform = away
                }, completion: { done in if done && bar.alpha == 0 { bar.isHidden = true; bar.transform = .identity } })
            }
            call.resolve(["height": visible ? Double(bar.frame.height) : 0])
        }
    }

    // The small buzz iPhone apps give on taps: "light" for buttons and links, "medium" for big
    // actions, "selection" for switches and chips, "success" when something is saved.
    // strong: the big coral buttons get a heavy thump (Duolingo-style); "medium" is a crisp, firm
    // tap at full strength.
    @objc func haptic(_ call: CAPPluginCall) {
        let style = call.getString("style") ?? "light"
        let strong = call.getBool("strong") ?? false
        DispatchQueue.main.async {
            switch style {
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "medium" where strong: UIImpactFeedbackGenerator(style: .heavy).impactOccurred(intensity: 1.0)
            case "medium": UIImpactFeedbackGenerator(style: .rigid).impactOccurred(intensity: 1.0)
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 1.0)
            }
            call.resolve()
        }
    }

    // Turns taps on the bar off and on (off while the first-time tour is showing).
    @objc func setEnabled(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? true
        DispatchQueue.main.async {
            self.bar?.isUserInteractionEnabled = enabled
            call.resolve()
        }
    }

    // Opens this app's page in iPhone Settings (its Notifications page where iOS allows it), the
    // only way back in once someone has said no to notifications.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var link = UIApplication.openSettingsURLString
            if #available(iOS 16.0, *) { link = UIApplication.openNotificationSettingsURLString }
            guard let url = URL(string: link) else { return call.resolve(["opened": false]) }
            UIApplication.shared.open(url) { ok in call.resolve(["opened": ok]) }
        }
    }

    // Apple's "Enjoying Pete's Postings?" rating sheet. iOS decides whether it actually shows
    // (at most 3 times a year per person, never in TestFlight), so this can't nag.
    @objc func requestReview(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let scene = UIApplication.shared.connectedScenes
                .first { $0.activationState == .foregroundActive } as? UIWindowScene
            if let scene = scene {
                if #available(iOS 16.0, *) { AppStore.requestReview(in: scene) }
                else { SKStoreReviewController.requestReview(in: scene) }
            }
            call.resolve(["requested": scene != nil])
        }
    }

    // The red number on the app icon goes away when the app is opened.
    @objc func clearBadge(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if #available(iOS 16.0, *) { UNUserNotificationCenter.current().setBadgeCount(0) }
            else { UIApplication.shared.applicationIconBadgeNumber = 0 }
            call.resolve()
        }
    }

    // The widgets' key to this account's feed (empty on sign-out), kept where the widget
    // extension can read it (the shared App Group), then the widgets redraw.
    @objc func setWidgetToken(_ call: CAPPluginCall) {
        let shared = UserDefaults(suiteName: "group.com.petespostings.app")
        let token = call.getString("token") ?? ""
        if token.isEmpty {
            shared?.removeObject(forKey: "widgetToken")
        } else {
            shared?.set(token, forKey: "widgetToken")
            if let base = call.getString("base") { shared?.set(base, forKey: "widgetBase") }
        }
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    // The tabs, from the page: [{ title, icon, selectedIcon, accent }] with SF Symbol names.
    // accent: drawn in coral whether or not it's selected (the Pro tab for free users).
    @objc func setTabs(_ call: CAPPluginCall) {
        guard let raw = call.getArray("items") as? [[String: Any]], !raw.isEmpty else { return call.reject("no items") }
        let coral = UIColor(red: 1, green: 107 / 255, blue: 91 / 255, alpha: 1)
        DispatchQueue.main.async {
            guard let bar = self.bar else { return call.resolve() }
            let selected = bar.selectedItem?.tag
            bar.items = raw.enumerated().map { i, t in
                let title = t["title"] as? String ?? ""
                var image = UIImage(systemName: t["icon"] as? String ?? "circle")
                var picked = UIImage(systemName: t["selectedIcon"] as? String ?? t["icon"] as? String ?? "circle")
                let item = UITabBarItem(title: title, image: nil, selectedImage: nil)
                if t["accent"] as? Bool == true {
                    image = image?.withTintColor(coral, renderingMode: .alwaysOriginal)
                    picked = picked?.withTintColor(coral, renderingMode: .alwaysOriginal)
                    item.setTitleTextAttributes([.foregroundColor: coral], for: .normal)
                }
                item.image = image
                item.selectedImage = picked
                item.tag = i
                return item
            }
            if let tag = selected, let items = bar.items, tag < items.count { bar.selectedItem = items[tag] }
            call.resolve()
        }
    }

    // index -1 clears the selection.
    @objc func select(_ call: CAPPluginCall) {
        let index = call.getInt("index") ?? -1
        DispatchQueue.main.async {
            guard let bar = self.bar, let items = bar.items else { return call.resolve() }
            bar.selectedItem = index >= 0 && index < items.count ? items[index] : nil
            call.resolve()
        }
    }
}
