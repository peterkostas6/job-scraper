import WidgetKit
import SwiftUI

// Home Screen and Lock Screen widgets. They read the signed-in account's newest matching roles
// from petespostings.com/api/app/widget, using the key the app saves in the shared App Group
// (NativeTabs.swift, setWidgetToken). iOS refreshes them about every 15 minutes, and again
// whenever the app opens.

private let appGroup = "group.com.petespostings.app"
private let navy = Color(red: 20 / 255, green: 33 / 255, blue: 61 / 255)
private let cream = Color(red: 244 / 255, green: 237 / 255, blue: 224 / 255)
private let coral = Color(red: 1, green: 107 / 255, blue: 91 / 255)

// MARK: - Data

struct Role: Codable, Hashable {
    let title: String
    let bank: String
    let location: String
    let detectedAt: Double
    let logo: String?
    let path: String
}

private struct Feed: Codable {
    let locked: Bool?
    let newToday: Int?
    let roles: [Role]?
}

enum FeedState {
    case signedOut, locked, roles(newToday: Int, roles: [Role])
}

struct RolesEntry: TimelineEntry {
    let date: Date
    let state: FeedState
    var logos: [String: UIImage] = [:]
}

private let sample = RolesEntry(date: Date(), state: .roles(newToday: 3, roles: [
    Role(title: "2027 Summer Analyst, Investment Banking", bank: "Goldman Sachs", location: "New York, NY", detectedAt: Date().addingTimeInterval(-240).timeIntervalSince1970 * 1000, logo: nil, path: "/recent"),
    Role(title: "2027 Summer Analyst, Sales & Trading", bank: "Morgan Stanley", location: "New York, NY", detectedAt: Date().addingTimeInterval(-1500).timeIntervalSince1970 * 1000, logo: nil, path: "/recent"),
    Role(title: "2027 Investment Banking Summer Analyst", bank: "Evercore", location: "New York, NY", detectedAt: Date().addingTimeInterval(-7200).timeIntervalSince1970 * 1000, logo: nil, path: "/recent"),
    Role(title: "2027 Summer Analyst, M&A", bank: "Lazard", location: "New York, NY", detectedAt: Date().addingTimeInterval(-14000).timeIntervalSince1970 * 1000, logo: nil, path: "/recent"),
]))

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> RolesEntry { sample }

    func getSnapshot(in context: Context, completion: @escaping (RolesEntry) -> Void) {
        if context.isPreview { return completion(sample) }
        Task { completion(await load()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RolesEntry>) -> Void) {
        Task {
            let entry = await load()
            completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60))))
        }
    }

    private func load() async -> RolesEntry {
        let shared = UserDefaults(suiteName: appGroup)
        guard let token = shared?.string(forKey: "widgetToken"), !token.isEmpty else {
            return RolesEntry(date: Date(), state: .signedOut)
        }
        let base = shared?.string(forKey: "widgetBase") ?? "https://petespostings.com"
        var feed: Feed?
        var parts = URLComponents(string: base + "/api/app/widget")
        parts?.queryItems = [URLQueryItem(name: "t", value: token)]
        if let url = parts?.url,
           let (data, response) = try? await URLSession.shared.data(from: url),
           (response as? HTTPURLResponse)?.statusCode == 200,
           let fresh = try? JSONDecoder().decode(Feed.self, from: data) {
            feed = fresh
            shared?.set(data, forKey: "widgetCache")
        } else if let cached = shared?.data(forKey: "widgetCache") {
            // Offline or the site is down: keep showing the last roles we had.
            feed = try? JSONDecoder().decode(Feed.self, from: cached)
        }
        guard let feed = feed else { return RolesEntry(date: Date(), state: .roles(newToday: 0, roles: [])) }
        if feed.locked == true { return RolesEntry(date: Date(), state: .locked) }
        let roles = feed.roles ?? []
        var logos: [String: UIImage] = [:]
        await withTaskGroup(of: (String, UIImage?).self) { group in
            for link in Set(roles.compactMap { $0.logo }) {
                group.addTask {
                    guard let url = URL(string: link), let (data, _) = try? await URLSession.shared.data(from: url) else { return (link, nil) }
                    return (link, UIImage(data: data))
                }
            }
            for await (link, image) in group { if let image = image { logos[link] = image } }
        }
        return RolesEntry(date: Date(), state: .roles(newToday: feed.newToday ?? 0, roles: roles), logos: logos)
    }
}

// MARK: - Helpers

private func appLink(_ path: String) -> URL {
    var parts = URLComponents()
    parts.scheme = "petespostings"
    parts.host = "open"
    parts.queryItems = [URLQueryItem(name: "path", value: path)]
    return parts.url!
}

private func ago(_ ms: Double, from now: Date) -> String {
    let s = max(0, now.timeIntervalSince1970 - ms / 1000)
    if s < 60 { return "now" }
    if s < 3600 { return "\(Int(s / 60))m" }
    if s < 86400 { return "\(Int(s / 3600))h" }
    return "\(Int(s / 86400))d"
}

private extension View {
    // iOS 17 draws widget backgrounds itself (and dims them on the Lock Screen / StandBy).
    @ViewBuilder func widgetBackground(_ color: Color) -> some View {
        if #available(iOS 17.0, *) { containerBackground(for: .widget) { color } }
        else { background(color) }
    }
}

struct BankMark: View {
    let role: Role
    let logos: [String: UIImage]
    var size: CGFloat = 26

    var body: some View {
        Group {
            if let link = role.logo, let image = logos[link] {
                Image(uiImage: image).resizable().scaledToFit().padding(size * 0.08).background(Color.white)
            } else {
                Text(String(role.bank.prefix(1))).font(.system(size: size * 0.5, weight: .bold)).foregroundColor(navy)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(cream)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
    }
}

struct Logo: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 2.5) {
            RoundedRectangle(cornerRadius: 1.5).fill(coral).frame(width: 15, height: 3)
            RoundedRectangle(cornerRadius: 1.5).fill(cream).frame(width: 12, height: 3)
            RoundedRectangle(cornerRadius: 1.5).fill(cream.opacity(0.4)).frame(width: 8, height: 3)
        }
    }
}

struct Message: View {
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Logo()
            Spacer(minLength: 0)
            Text(text).font(.system(size: 14, weight: .semibold)).foregroundColor(cream).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private func message(for state: FeedState) -> String? {
    switch state {
    case .signedOut: return "Open Pete's Postings to sign in."
    case .locked: return "Open the app to get Premium and see new roles here."
    case .roles(_, let roles): return roles.isEmpty ? "No new matches this month. They'll show up here the second they post." : nil
    }
}

// MARK: - Home Screen: latest roles (medium, large)

struct LatestRolesView: View {
    let entry: RolesEntry
    @Environment(\.widgetFamily) var family

    // Roles per size: medium 3, large 6, extra large (iOS 27 iPhones) 10.
    private var rowCount: Int {
        if #available(iOS 27.0, *), family == .systemExtraLargePortrait { return 10 }
        return family == .systemLarge ? 6 : 3
    }
    private var big: Bool { rowCount > 3 }

    var body: some View {
        Group {
            if let text = message(for: entry.state) {
                Message(text: text)
            } else if case .roles(_, let roles) = entry.state, family == .systemSmall {
                smallView(roles.first)
            } else if case .roles(let newToday, let roles) = entry.state {
                VStack(alignment: .leading, spacing: big ? 10 : 7) {
                    HStack(spacing: 7) {
                        Logo()
                        Text("Latest roles").font(.system(size: 13, weight: .bold)).foregroundColor(cream)
                        Spacer()
                        if newToday > 0 { Text("\(newToday) today").font(.system(size: 12, weight: .semibold)).foregroundColor(coral) }
                    }
                    ForEach(roles.prefix(rowCount), id: \.self) { role in
                        Link(destination: appLink(role.path)) {
                            HStack(spacing: 9) {
                                BankMark(role: role, logos: entry.logos, size: big ? 32 : 28)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(role.title).font(.system(size: 13, weight: .semibold)).foregroundColor(cream).lineLimit(1)
                                    Text(role.bank + (role.location.isEmpty ? "" : " · " + role.location)).font(.system(size: 11)).foregroundColor(cream.opacity(0.6)).lineLimit(1)
                                }
                                Spacer(minLength: 4)
                                Text(ago(role.detectedAt, from: entry.date)).font(.system(size: 11, weight: .medium)).foregroundColor(cream.opacity(0.6))
                            }
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .widgetBackground(navy)
        .widgetURL(appLink(family == .systemSmall ? (latestPath ?? "/recent") : "/recent"))
    }

    private var latestPath: String? { if case .roles(_, let roles) = entry.state { return roles.first?.path }; return nil }

    // Small: just the newest match, like a mini job alert.
    @ViewBuilder private func smallView(_ role: Role?) -> some View {
        if let role = role {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    BankMark(role: role, logos: entry.logos, size: 34)
                    Spacer()
                    Text(ago(role.detectedAt, from: entry.date)).font(.system(size: 12, weight: .semibold)).foregroundColor(coral)
                }
                Spacer(minLength: 6)
                Text(role.title).font(.system(size: 14, weight: .bold)).foregroundColor(cream).lineLimit(3)
                Text(role.bank).font(.system(size: 11)).foregroundColor(cream.opacity(0.6)).lineLimit(1).padding(.top, 3)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        } else {
            Message(text: message(for: entry.state) ?? "")
        }
    }
}

private var latestFamilies: [WidgetFamily] {
    if #available(iOS 27.0, *) { return [.systemSmall, .systemMedium, .systemLarge, .systemExtraLargePortrait] }
    return [.systemSmall, .systemMedium, .systemLarge]
}

struct LatestRolesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LatestRoles", provider: Provider()) { entry in
            LatestRolesView(entry: entry)
        }
        .configurationDisplayName("Latest roles")
        .description("Your newest matching roles, the moment banks post them.")
        .supportedFamilies(latestFamilies)
    }
}

// MARK: - New today (small Home Screen + Lock Screen)

struct NewTodayView: View {
    let entry: RolesEntry
    @Environment(\.widgetFamily) var family

    private var newToday: Int { if case .roles(let n, _) = entry.state { return n }; return 0 }
    private var newest: Role? { if case .roles(_, let roles) = entry.state { return roles.first }; return nil }
    private var ready: Bool { if case .roles = entry.state { return true }; return false }

    var body: some View {
        content.widgetURL(appLink("/recent"))
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryInline:
            Text(ready ? "\(newToday) new role\(newToday == 1 ? "" : "s") today" : "Pete's Postings").widgetBackground(.clear)
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: -2) {
                    Text(ready ? "\(newToday)" : "–").font(.system(size: 22, weight: .bold))
                    Text("new").font(.system(size: 10, weight: .semibold))
                }
            }
            .widgetBackground(.clear)
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text(ready ? "\(newToday) new today" : "Pete's Postings").font(.system(size: 14, weight: .bold))
                if let role = newest {
                    Text("\(role.bank) · \(ago(role.detectedAt, from: entry.date))").font(.system(size: 12, weight: .semibold))
                    Text(role.title).font(.system(size: 12)).lineLimit(1)
                } else {
                    Text(message(for: entry.state) ?? "").font(.system(size: 12)).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetBackground(.clear)
        default:
            Group {
                if let text = message(for: entry.state), newest == nil {
                    Message(text: text)
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        Logo()
                        Spacer(minLength: 0)
                        Text("\(newToday)").font(.system(size: 44, weight: .heavy)).foregroundColor(cream)
                        Text("new role\(newToday == 1 ? "" : "s") today").font(.system(size: 12, weight: .semibold)).foregroundColor(coral)
                        if let role = newest {
                            Text("\(role.bank) · \(ago(role.detectedAt, from: entry.date))").font(.system(size: 11)).foregroundColor(cream.opacity(0.6)).lineLimit(1).padding(.top, 6)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .widgetBackground(navy)
        }
    }
}

struct NewTodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NewToday", provider: Provider()) { entry in
            NewTodayView(entry: entry)
        }
        .configurationDisplayName("New today")
        .description("How many matching roles posted today, and the newest one.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct PetesWidgets: WidgetBundle {
    var body: some Widget {
        LatestRolesWidget()
        NewTodayWidget()
    }
}
