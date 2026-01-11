//
//  HCASendSplashView.swift
//  HCASend
//
//  Animated splash that uses HCASendLogo if available,
//  otherwise falls back to a gradient "SS" badge.
//  When finished, it flips isActive to false so the app shows the main UI.
//

import SwiftUI

struct HCASendSplashView: View {
    @Binding var isActive: Bool

    @State private var scale: CGFloat = 0.85
    @State private var opacity: Double = 0.0

    var body: some View {
        ZStack {
            // Background
            LinearGradient(
                colors: [
                    Color.black,
                    Color(red: 0.05, green: 0.05, blue: 0.15)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            VStack(spacing: 16) {
                // Logo (real asset if present, fallback otherwise)
                HCASendLogoView()
                    .scaleEffect(scale)
                    .opacity(opacity)
                    .shadow(radius: 20)

                Text("HCASend")
                    .font(.system(size: 32, weight: .semibold, design: .rounded))
                    .foregroundColor(.white)
                    .opacity(opacity)

                Text("Instant, safe peer-to-peer sends")
                    .font(.system(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(.white.opacity(0.7))
                    .opacity(opacity * 0.9)
            }
        }
        .onAppear {
            runAnimation()
        }
    }

    private func runAnimation() {
        // Simple scale / fade in
        withAnimation(.easeOut(duration: 0.8)) {
            scale = 1.0
            opacity = 1.0
        }

        // Hold for a moment, then hide splash
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) {
            withAnimation(.easeIn(duration: 0.4)) {
                isActive = false
            }
        }
    }
}

// MARK: - Logo View with Safe Fallback

struct HCASendLogoView: View {
    var body: some View {
        if let uiImage = UIImage(named: "HCASendLogo") {
            // Use the real asset if it exists (no console spam)
            Image(uiImage: uiImage)
                .resizable()
                .scaledToFit()
                .frame(width: 120, height: 120)
                .clipShape(RoundedRectangle(cornerRadius: 32, style: .continuous))
        } else {
            // Fallback: gradient badge with “SS”
            ZStack {
                RoundedRectangle(cornerRadius: 32, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 0.15, green: 0.7, blue: 1.0),
                                Color(red: 0.3, green: 0.9, blue: 0.7)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 120, height: 120)

                Text("SS")
                    .font(.system(size: 48, weight: .bold, design: .rounded))
                    .foregroundColor(.white)
            }
        }
    }
}

#Preview {
    HCASendSplashView(isActive: .constant(true))
}
