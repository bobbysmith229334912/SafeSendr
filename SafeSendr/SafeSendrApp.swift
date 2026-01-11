//
//  HCASendApp.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//  Updated: Stripe publishable key initialization (REQUIRED) + auto sign-in on launch
//

import SwiftUI
import StripePaymentSheet   // ✅ REQUIRED

@main
struct HCASendApp: App {

    // MARK: - Global App State

    /// One shared HCASendViewModel for the entire app
    @StateObject private var viewModel = HCASendViewModel()

    /// Controls whether the animated splash is visible
    @State private var showSplash: Bool = true

    // MARK: - App Init (Stripe setup happens HERE)

    init() {
        // 🔑 SET STRIPE PUBLISHABLE KEY (LIVE or TEST)
        // MUST be done once at app launch
        StripeAPI.defaultPublishableKey = "pk_live_51HS7xiBjrVk7khdKSLKVl1UI9r86Yf38FOCSDzQv9oArx9BWWFaEwo4aXqMhVOwhUZ0sbIAc6dzVcbb3Y08XNTXX00uz9oGxZs"

        // Optional sanity log
        print("✅ Stripe publishable key configured")
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                // Main tab-based app UI
                HCASendRootView()
                    .environmentObject(viewModel)
                    .onAppear {
                        // ✅ Auto sign-in using saved ID/email (if present)
                        viewModel.appDidLaunch()
                    }

                // Splash overlay on first launch
                if showSplash {
                    HCASendSplashView(isActive: $showSplash)
                        .transition(.opacity)
                        .zIndex(1)
                }
            }
        }
    }
}
