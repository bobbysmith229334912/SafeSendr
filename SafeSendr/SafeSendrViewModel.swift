//
//  HCASendViewModel.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//  Updated: Auto sign-in + saved identity + hardened network handling.
//

import Foundation

// MARK: - Activity Models

struct TransferRecord: Identifiable {
    let id: UUID
    let fromUserId: String
    let toUserId: String
    let amountCents: Int
    let createdAt: Date
}

struct ReportRecord: Identifiable {
    let id: UUID
    let reporterId: String
    let reportedId: String
    let reason: String
    let reportCountAfter: Int?
    let statusAfter: String?
    let createdAt: Date
}

// MARK: - ViewModel

@MainActor
final class HCASendViewModel: ObservableObject {

    // MARK: - Identity / current user

    @Published var currentUserId: String = ""
    @Published var currentEmail: String = ""
    @Published var currentUser: HCASendUser?

    // MARK: - Wallet inputs

    @Published var topupAmountDollars: String = ""
    @Published var sendAmountDollars: String = ""
    @Published var targetUserId: String = ""

    // MARK: - UI State

    @Published var isLoading: Bool = false
    @Published var errorMessage: String?
    @Published var lastSuccessMessage: String?

    // MARK: - Last server results

    @Published var lastSendResult: SendResponse?
    @Published var lastReportResult: ReportResponse?

    // MARK: - Activity log

    @Published var transfers: [TransferRecord] = []
    @Published var reports: [ReportRecord] = []

    // MARK: - Private

    private let api = HCASendAPI()

    // Saved identity keys (UserDefaults)
    private let savedUserIdKey = "hcasend.savedUserId"
    private let savedEmailKey  = "hcasend.savedEmail"

    // =========================================================
    // MARK: - App lifecycle hook (call this once on launch)
    // =========================================================

    func appDidLaunch() {
        let savedUserId = UserDefaults.standard.string(forKey: savedUserIdKey) ?? ""
        let savedEmail  = UserDefaults.standard.string(forKey: savedEmailKey) ?? ""

        guard !savedUserId.isEmpty, !savedEmail.isEmpty else {
            return
        }

        // Pre-fill UI values
        currentUserId = savedUserId
        currentEmail = savedEmail

        // Auto-login silently
        Task { [weak self] in
            guard let self else { return }
            await self.registerOrLogin(silent: true)
        }
    }

    // =========================================================
    // MARK: - Public API used by your views
    // =========================================================

    func registerOrLogin() async {
        await registerOrLogin(silent: false)
    }

    private func registerOrLogin(silent: Bool) async {
        let trimmedId = currentUserId.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedEmail = currentEmail.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !trimmedId.isEmpty, !trimmedEmail.isEmpty else {
            if !silent { errorMessage = "Enter a HCA Send ID and email." }
            return
        }

        isLoading = !silent
        if !silent {
            errorMessage = nil
            lastSuccessMessage = nil
        }

        defer { isLoading = false }

        do {
            print("👉 registerOrLogin: calling backend for userId=\(trimmedId)")
            let user = try await api.register(userId: trimmedId, email: trimmedEmail)

            self.currentUser = user
            self.currentUserId = user.userId
            self.currentEmail = user.email ?? trimmedEmail

            // Save identity for auto-login next time
            UserDefaults.standard.set(self.currentUserId, forKey: savedUserIdKey)
            UserDefaults.standard.set(self.currentEmail, forKey: savedEmailKey)

            if !silent {
                self.lastSuccessMessage = "Welcome, \(user.userId)"
            }

            print("✅ registerOrLogin success for \(user.userId)")
        } catch let apiError as HCASendAPIError {
            if !silent { self.errorMessage = apiError.localizedDescription }
            print("❌ registerOrLogin HCASendAPIError: \(apiError.localizedDescription)")
        } catch {
            if !silent { self.errorMessage = "Can’t reach HCA Send right now. Please try again." }
            print("❌ registerOrLogin generic error: \(error.localizedDescription)")
        }
    }

    func addFundsFromView(topupText: String) {
        let clean = topupText
            .replacingOccurrences(of: "$", with: "")
            .replacingOccurrences(of: ",", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        topupAmountDollars = clean

        Task { [weak self] in
            guard let self else { return }
            await self.addFunds()
        }
    }

    func addFunds() async {
        guard let user = currentUser else {
            errorMessage = "Log in first to add funds."
            return
        }

        let cents = cents(fromDollarsString: topupAmountDollars)
        guard cents > 0 else {
            errorMessage = "Enter a valid dollar amount."
            return
        }

        isLoading = true
        errorMessage = nil
        lastSuccessMessage = nil
        defer { isLoading = false }

        do {
            let newBalance = try await api.confirmTopup(userId: user.userId, amountCents: cents)

            var updated = user
            updated.balanceCents = newBalance
            self.currentUser = updated

            self.topupAmountDollars = ""

            let record = TransferRecord(
                id: UUID(),
                fromUserId: "CARD",
                toUserId: user.userId,
                amountCents: cents,
                createdAt: Date()
            )
            self.transfers.insert(record, at: 0)

            self.lastSuccessMessage = "Added \(formattedDollars(cents)) to your wallet."
        } catch let apiError as HCASendAPIError {
            self.errorMessage = apiError.localizedDescription
        } catch {
            self.errorMessage = "We couldn’t add funds right now. Please try again."
        }
    }

    func sendMoney() async {
        guard let user = currentUser else {
            errorMessage = "Log in first to send money."
            return
        }

        let trimmedTarget = targetUserId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedTarget.isEmpty else {
            errorMessage = "Enter a recipient HCA Send ID."
            return
        }

        let cents = cents(fromDollarsString: sendAmountDollars)
        guard cents > 0 else {
            errorMessage = "Enter a valid dollar amount."
            return
        }

        isLoading = true
        errorMessage = nil
        lastSuccessMessage = nil
        defer { isLoading = false }

        do {
            let response = try await api.send(
                fromUserId: user.userId,
                toUserId: trimmedTarget,
                amountCents: cents
            )

            if response.fromUser.userId == user.userId {
                self.currentUser = response.fromUser
            } else if response.toUser.userId == user.userId {
                self.currentUser = response.toUser
            }

            self.lastSendResult = response
            self.sendAmountDollars = ""

            let record = TransferRecord(
                id: UUID(),
                fromUserId: response.fromUser.userId,
                toUserId: response.toUser.userId,
                amountCents: cents,
                createdAt: Date()
            )
            self.transfers.insert(record, at: 0)

            self.lastSuccessMessage = "Sent \(formattedDollars(cents)) to \(response.toUser.userId)."
        } catch let apiError as HCASendAPIError {
            self.errorMessage = apiError.localizedDescription
        } catch {
            self.errorMessage = "We couldn’t send money right now. Please try again."
        }
    }

    func reportTargetUser() async {
        guard let user = currentUser else {
            errorMessage = "Log in first to file a report."
            return
        }

        let trimmedId = targetUserId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedId.isEmpty else {
            errorMessage = "Enter a HCA Send ID to report."
            return
        }

        let reason = "Suspicious activity reported from iOS app."

        isLoading = true
        errorMessage = nil
        lastSuccessMessage = nil
        defer { isLoading = false }

        do {
            let response = try await api.reportUser(
                reporterId: user.userId,
                reportedId: trimmedId,
                reason: reason
            )

            self.lastReportResult = response

            let record = ReportRecord(
                id: UUID(),
                reporterId: user.userId,
                reportedId: trimmedId,
                reason: reason,
                reportCountAfter: response.reportedUser.reportCount,
                statusAfter: response.reportedUser.status,
                createdAt: Date()
            )
            self.reports.insert(record, at: 0)

            self.lastSuccessMessage = response.message
        } catch let apiError as HCASendAPIError {
            self.errorMessage = apiError.localizedDescription
        } catch {
            self.errorMessage = "We couldn’t submit your report. Please try again."
        }
    }

    // =========================================================
    // MARK: - Helpers
    // =========================================================

    private func cents(fromDollarsString text: String) -> Int {
        let clean = text
            .replacingOccurrences(of: "$", with: "")
            .replacingOccurrences(of: ",", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard let value = Double(clean) else { return 0 }
        return Int((value * 100.0).rounded())
    }

    func formattedDollars(_ cents: Int) -> String {
        let value = Double(cents) / 100.0
        return String(format: "$%.2f", value)
    }
}
