import SwiftUI

@main
struct CasaApp: App {
    /// Until the page has loaded, the launch screen's picture stays over it: without it, the web view
    /// shows black between the launch screen and the page's own splash (index.html), which is the
    /// same picture in the same place.
    @State private var isPageLoaded = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                WebContainerView(onLoaded: { isPageLoaded = true })
                if !isPageLoaded {
                    Color.black
                    Image("Splash")
                }
            }
            .ignoresSafeArea()
            .background(Color.black)
        }
    }
}
