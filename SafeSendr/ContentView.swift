//
//  ContentView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/3/25.
//

import SwiftUI

struct ContentView: View {
    @EnvironmentObject var vm: HCASendViewModel
    @Environment(\.openURL) private var openURL

    // MARK: - Local UI state (don’t bind text fields directly to ViewModel)

    @State private var userIdInput: String = ""
    @State private var emailInput: String = ""

    @State private var topupInput: String = ""
    @State private var sendTargetInput: String = ""
    @State private var sendAmountInput: String = ""

    var body: some View {
        NavigationStack {
            ZStack {
                // Background
                LinearGradient(
                    colors: [
                        Color(.systemGray6),
                        Color(.systemBackground)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {

                        // MARK: - App Header
                        VStack(alignment: .leading, spacing: 4) {
                            Text("HCA Send")
                                .font(.largeTitle.bold())
                            Text("Safer cash transfers, instant and simple.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal)

                        // MARK: - Balance Card
                        if let user = vm.currentUser {
                            balanceCard(for: user)
                        } else {
                            emptyBalanceCard
                        }

                        // MARK: - Identity / Login Card
                        identityCard

                        // MARK: - Send Money Card
                        if vm.currentUser != nil {
                            sendMoneyCard
                        }

                        // MARK: - Safety / Reports Card
                        if vm.currentUser != nil {
                            safetyCard
                        }

                        // MARK: - Help & Info
                        helpAndInfoSection

                        // MARK: - Status Messages
                        statusSection
                    }
                    .padding(.vertical, 16)
                }

                // MARK: - Loading Overlay
                if vm.isLoading {
                    Color.black.opacity(0.25)
                        .ignoresSafeArea()
                    ProgressView("Working…")
                        .padding()
                        .background(.thinMaterial)
                        .cornerRadius(14)
                }
            }
            .navigationBarHidden(true)
            .onAppear {
                // Sync local fields from ViewModel on first load
                userIdInput = vm.currentUserId
                emailInput  = vm.currentEmail
            }
        }
    }

    // MARK: - Identity / Login

    @ViewBuilder
    private var identityCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Your HCA Send ID")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 10) {
                TextField("Choose a unique ID", text: $userIdInput)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)

                TextField("Email address", text: $emailInput)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)

                Button {
                    Task {
                        // Push local fields into ViewModel
                        vm.currentUserId = userIdInput
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        vm.currentEmail  = emailInput
                            .trimmingCharacters(in: .whitespacesAndNewlines)

                        await vm.registerOrLogin()

                        // Pull back normalized values from backend
                        userIdInput = vm.currentUserId
                        emailInput  = vm.currentEmail
                    }
                } label: {
                    HStack {
                        Spacer()
                        Text("Register / Login")
                            .fontWeight(.semibold)
                        Spacer()
                    }
                    .padding(.vertical, 10)
                    .background(Color.blue)
                    .foregroundColor(.white)
                    .cornerRadius(10)
                }
                .disabled(vm.isLoading)
            }
        }
        .padding()
        .background(
            RoundedRectangle(cornerRadius: 18)
                .fill(Color(.systemBackground))
                .shadow(color: .black.opacity(0.06), radius: 10, y: 6)
        )
        .padding(.horizontal)
    }

    // MARK: - Balance Card

    private func balanceCard(for user: HCASendUser) -> some View {
        let balanceText = formatDollars(user.balanceCents ?? 0)

        return VStack(alignment: .leading, spacing: 12) {
            Text("Wallet")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Available balance")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Text(balanceText)
                            .font(.system(size: 32, weight: .bold, design: .rounded))
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 4) {
                        Text("Status")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text((user.status ?? "active").capitalized)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(
                                (user.status ?? "active") == "active" ? .green : .red
                            )
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 10) {
                    Text("Add funds")
                        .font(.caption)
                        .foregroundStyle(.secondary)

                    HStack(spacing: 10) {
                        TextField("Amount in $", text: $topupInput)
                            .keyboardType(.decimalPad)
                            .textFieldStyle(.roundedBorder)

                        Button {
                            vm.addFundsFromView(topupText: topupInput)
                            topupInput = ""
                        } label: {
                            Text("Top Up")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Color.blue.opacity(0.12))
                                .foregroundColor(.blue)
                                .cornerRadius(10)
                        }
                        .disabled(
                            topupInput
                                .trimmingCharacters(in: .whitespacesAndNewlines)
                                .isEmpty ||
                            vm.isLoading
                        )
                    }

                    Text("Direct wallet funding (backend verified).")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding()
        .background(
            RoundedRectangle(cornerRadius: 22)
                .fill(Color(.systemBackground))
                .shadow(color: .black.opacity(0.08), radius: 18, y: 10)
        )
        .padding(.horizontal)
    }

    // MARK: - Empty Balance Card

    @ViewBuilder
    private var emptyBalanceCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Wallet")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 8) {
                Text("$0.00")
                    .font(.system(size: 28, weight: .bold, design: .rounded))

                Text("Register or log in above to create an HCA Send wallet.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding()
        .background(
            RoundedRectangle(cornerRadius: 22)
                .fill(Color(.systemBackground))
                .shadow(color: .black.opacity(0.06), radius: 10, y: 6)
        )
        .padding(.horizontal)
    }

    // MARK: - Send Money Card

    @ViewBuilder
    private var sendMoneyCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Send Money")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 12) {
                TextField("Recipient HCA Send ID", text: $sendTargetInput)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)

                TextField("Amount in $", text: $sendAmountInput)
                    .keyboardType(.decimalPad)
                    .textFieldStyle(.roundedBorder)

                Button {
                    Task {
                        vm.targetUserId      = sendTargetInput
                        vm.sendAmountDollars = sendAmountInput
                        await vm.sendMoney()
                        sendAmountInput = ""
                    }
                } label: {
                    HStack {
                        Spacer()
                        Text("Send securely")
                            .fontWeight(.semibold)
                        Spacer()
                    }
                    .padding(.vertical, 10)
                    .background(Color.green)
                    .foregroundColor(.white)
                    .cornerRadius(10)
                }
                .disabled(
                    sendTargetInput
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                        .isEmpty ||
                    sendAmountInput
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                        .isEmpty ||
                    vm.currentUser == nil ||
                    vm.isLoading
                )

                if let result = vm.lastSendResult {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Last transfer")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text("To: \(result.toUser.userId)")
                            .font(.subheadline)
                        Text("Platform fee: \(formatDollars(result.platformFeeCents))")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.top, 4)
                }
            }
        }
        .padding()
        .background(
            RoundedRectangle(cornerRadius: 18)
                .fill(Color(.systemBackground))
                .shadow(color: .black.opacity(0.05), radius: 8, y: 4)
        )
        .padding(.horizontal)
    }

    // MARK: - Safety Card

    @ViewBuilder
    private var safetyCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Safety & Reports")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 10) {
                Text("If someone acts suspicious, report their ID. After enough reports, their account may be locked.")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                Button(role: .destructive) {
                    Task {
                        vm.targetUserId = sendTargetInput
                        await vm.reportTargetUser()
                    }
                } label: {
                    HStack {
                        Spacer()
                        Text("Report current target user")
                            .fontWeight(.semibold)
                        Spacer()
                    }
                    .padding(.vertical, 10)
                    .background(Color.red.opacity(0.1))
                    .foregroundColor(.red)
                    .cornerRadius(10)
                }

                if let report = vm.lastReportResult {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Last report")
                            .font(.caption)
                            .foregroundStyle(.secondary)

                        Text(report.message)
                            .font(.subheadline)

                        if let status = report.reportedUser.status {
                            Text("Status: \(status)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }

                        if let count = report.reportedUser.reportCount {
                            Text("Total reports: \(count)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.top, 4)
                }
            }
        }
        .padding()
        .background(
            RoundedRectangle(cornerRadius: 18)
                .fill(Color(.systemBackground))
                .shadow(color: .black.opacity(0.05), radius: 8, y: 4)
        )
        .padding(.horizontal)
    }

    // MARK: - Help & Info

    @ViewBuilder
    private var helpAndInfoSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Help & Info")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(.secondary)

            infoRow(
                icon: "questionmark.circle",
                title: "How to use HCA Send",
                urlString: "https://hardcoreamature.com/how-to-use-hca-send-help-page/"
            )

            infoRow(
                icon: "sparkles",
                title: "Why use HCA Send vs other money apps",
                urlString: "https://hardcoreamature.com/why-use-hca-send-vs-other-money-apps/"
            )

            infoRow(
                icon: "doc.text.magnifyingglass",
                title: "Privacy Policy",
                urlString: "https://hardcoreamature.com/hca-send-privacy-policy/"
            )

            infoRow(
                icon: "doc.text",
                title: "Terms of Use",
                urlString: "https://hardcoreamature.com/hca-send-terms-of-use/"
            )

            infoRow(
                icon: "lifepreserver",
                title: "Support & Contact",
                urlString: "https://hardcoreamature.com/hca-send-support/"
            )
        }
        .padding(.horizontal)
    }

    /// Reusable row that opens an external URL in Safari.
    private func infoRow(icon: String, title: String, urlString: String) -> some View {
        Button {
            if let url = URL(string: urlString) {
                openURL(url)
            }
        } label: {
            HStack {
                Image(systemName: icon)
                Text(title)
                Spacer()
                Image(systemName: "arrow.up.right.square")
                    .foregroundColor(.secondary)
            }
            .padding(10)
            .background(Color(.systemBackground))
            .cornerRadius(10)
            .shadow(color: .black.opacity(0.03), radius: 4, y: 2)
        }
    }

    // MARK: - Status Messages

    @ViewBuilder
    private var statusSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error = vm.errorMessage {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundColor(.red)
                    Text(error)
                        .font(.footnote)
                }
                .padding(10)
                .background(Color.red.opacity(0.08))
                .cornerRadius(10)
            } else if let success = vm.lastSuccessMessage {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundColor(.green)
                    Text(success)
                        .font(.footnote)
                }
                .padding(10)
                .background(Color.green.opacity(0.08))
                .cornerRadius(10)
            }
        }
        .padding(.horizontal)
        .padding(.bottom, 12)
    }

    // MARK: - Local formatter

    private func formatDollars(_ cents: Int) -> String {
        let value = Double(cents) / 100.0
        return String(format: "$%.2f", value)
    }
}

#Preview {
    ContentView()
        .environmentObject(HCASendViewModel())
}
