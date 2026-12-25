import SwiftUI

struct NoticesView: View {
    @Environment(Core.self) private var core
    @Environment(\.openURL) private var openURL
    @State private var isClearing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(core.state.notices, content: row)
                    if core.state.notices.isEmpty { Text("No notices").font(.subheadline).foregroundStyle(Color.muted).padding(.top, 40) }
                }
                .padding(.horizontal, 16).padding(.bottom, 24)
                .animation(.snappy, value: core.state.notices)
            }
            .background(Color.ground)
            .refreshable { try? await core.run("syncNow") }
            .navigationTitle("Notices")
            .toolbar {
                if !core.state.notices.isEmpty { Button("Clear all") { isClearing = true } }
            }
            .confirmationDialog("Clear all notices on every device?", isPresented: $isClearing, titleVisibility: .visible) {
                Button("Clear all", role: .destructive) { core.act("dismissAllNotices") }
            }
        }
    }

    private func row(_ notice: Notice) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(notice.course.isEmpty ? "Brightspace" : notice.course)
                Spacer()
                if let posted = ISO.date(notice.postedAt) { Text(posted, format: .dateTime.month(.abbreviated).day()) }
            }
            .font(.caption).foregroundStyle(Color.muted)
            Text(notice.title).font(.body.weight(notice.status == "unread" ? .semibold : .regular)).foregroundStyle(Color.ink)
            if let summary = notice.summary, !summary.isEmpty { Text(summary).font(.subheadline).foregroundStyle(Color.inkSoft) }
            HStack(spacing: 18) {
                if let url = notice.url {
                    // Opening the announcement counts as reading it.
                    Button("Open") { openURL(url); core.act("readNotice", notice.id) }.accessibilityLabel("Open \(notice.title)")
                }
                if notice.status == "unread" { Button("Mark read") { core.act("readNotice", notice.id) }.accessibilityLabel("Mark \(notice.title) read") }
                Button("Dismiss") { core.act("dismissNotice", notice.id) }.accessibilityLabel("Dismiss \(notice.title)")
            }
            .font(.subheadline.weight(.medium)).frame(minHeight: 32)
        }
        .ticket()
    }
}
