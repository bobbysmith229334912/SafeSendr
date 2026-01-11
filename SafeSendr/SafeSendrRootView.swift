//  HCASendRootView.swift
//  HCASend
//
//  Main tab layout: Wallet / Activity / Profile
//

import SwiftUI

struct HCASendRootView: View {
    @EnvironmentObject var vm: HCASendViewModel

    var body: some View {
        TabView {
            // ✅ This is the main wallet screen we wired to the live backend
            ContentView()
                .tabItem {
                    Label("Wallet", systemImage: "creditcard")
                }

            ActivityView()
                .tabItem {
                    Label("Activity", systemImage: "list.bullet.rectangle")
                }

            ProfileView()
                .tabItem {
                    Label("Profile", systemImage: "person.crop.circle")
                }
        }
    }
}


#Preview {
    HCASendRootView()
        .environmentObject(HCASendViewModel())
}
