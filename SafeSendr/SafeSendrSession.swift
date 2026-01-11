//
//  HCASendSession.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//

import Foundation
import SwiftUI

@MainActor
final class HCASendSession: ObservableObject {

    // Current logged-in / registered HCASend user
    @Published var currentUser: HCASendUser?

    // Simple UI state
    @Published var isLoading: Bool = false
    @Published var lastErrorMessage: String?
    @Published var lastSuccessMessage: String?

    // Inject your API client
    private let api = HCASendAPI()

    // MARK: - Public Actions

    func clearMessages() {
        lastErrorMessage = nil
        lastSuccessMessage = nil
    }

    func register(userId: String, email: String) async {
        clearMessages()
        isLoading = true
        defer { isLoading = false }

        do {
            let user = try await api.register(userId: userId, email: email)
            currentUser = user
            lastSuccessMessage = "Registered as \(user.userId)"
        } catch {
            lastErrorMessage = error.localizedDescription
            print("❌ register error:", error)
        }
    }

    func confirmTopup(amountDollars: Double) async {
        guard let user = currentUser else {
            lastErrorMessage = "No current user. Register first."
            return
        }

        clearMessages()
        isLoading = true
        defer { isLoading = false }

        let amountCents = Int((amountDollars * 100.0).rounded())

        do {
            let newBalance = try await api.confirmTopup(
                userId: user.userId,
                amountCents: amountCents
            )

            // Update local user balance
            let updated = HCASendUser(
                userId: user.userId,
                email: user.email,
                stripeCustomerId: user.stripeCustomerId,
                balanceCents: newBalance,
                status: user.status,
                reportCount: user.reportCount
            )
            currentUser = updated
            lastSuccessMessage = "Top-up successful. New balance: \(Double(newBalance) / 100.0) USD"
        } catch {
            lastErrorMessage = error.localizedDescription
            print("❌ confirmTopup error:", error)
        }
    }

    func send(
        toUserId: String,
        amountDollars: Double
    ) async {
        guard let user = currentUser else {
            lastErrorMessage = "No current user. Register first."
            return
        }

        clearMessages()
        isLoading = true
        defer { isLoading = false }

        let amountCents = Int((amountDollars * 100.0).rounded())

        do {
            let response = try await api.send(
                fromUserId: user.userId,
                toUserId: toUserId,
                amountCents: amountCents
            )

            // Update local balances with what backend returned
            currentUser = response.fromUser
            lastSuccessMessage = "Sent \(Double(amountCents) / 100.0) to \(response.toUser.userId). " +
                                 "Platform fee: \(Double(response.platformFeeCents) / 100.0)"
        } catch {
            lastErrorMessage = error.localizedDescription
            print("❌ send error:", error)
        }
    }

    func reportUser(
        reportedId: String,
        reason: String
    ) async {
        guard let user = currentUser else {
            lastErrorMessage = "No current user. Register first."
            return
        }

        clearMessages()
        isLoading = true
        defer { isLoading = false }

        do {
            let response = try await api.reportUser(
                reporterId: user.userId,
                reportedId: reportedId,
                reason: reason
            )
            lastSuccessMessage = response.message
        } catch {
            lastErrorMessage = error.localizedDescription
            print("❌ reportUser error:", error)
        }
    }
}
