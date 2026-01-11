//
//  HCASendAPI.swift
//  HCASend
//
//  Live HCASend backend client (apiV1)
//
//  Created by Bobby Smith on 12/3/25.
//  Updated: Real-money Stripe PaymentIntent support + persistent deviceId (Keychain).
//

import Foundation
import Security

// MARK: - Models

struct HCASendUser: Codable, Identifiable {
    var id: String { userId }

    var userId: String
    var email: String?
    var stripeCustomerId: String?
    var balanceCents: Int?
    var status: String?
    var reportCount: Int?
}

// Response models

struct RegisterResponse: Codable {
    let ok: Bool
    let user: HCASendUser
    let error: String?
}

struct TopupResponse: Codable {
    let ok: Bool
    let balanceCents: Int
    let error: String?
}

/// Backend returns BOTH clientSecret + paymentIntentId
struct AddFundsResponse: Codable {
    let ok: Bool
    let clientSecret: String
    let paymentIntentId: String
    let error: String?
}

struct SendResponse: Codable {
    let ok: Bool
    let fromUser: HCASendUser
    let toUser: HCASendUser
    let platformFeeCents: Int
}

struct ReportResponse: Codable {
    let ok: Bool
    let reportedUser: HCASendUser
    let statusChanged: Bool
    let message: String
    let lastReason: String?
}

// MARK: - API Error

enum HCASendAPIError: Error, LocalizedError {
    case invalidURL
    case invalidResponse
    case httpError(Int)
    case serverMessage(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid backend URL."
        case .invalidResponse:
            return "Invalid response from server."
        case .httpError(let code):
            return "Server error (code \(code)). Please try again."
        case .serverMessage(let msg):
            return msg
        }
    }
}

// MARK: - Device Identity (Keychain)

private enum HCASendDeviceIdentity {
    private static let service = "com.hardcoreamature.hcasend"
    private static let account = "hcasend.deviceId"

    static func getOrCreateDeviceId() -> String {
        if let existing = loadKeychainString() {
            return existing
        }
        let newId = UUID().uuidString.lowercased()
        saveKeychainString(newId)
        return newId
    }

    private static func loadKeychainString() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let str = String(data: data, encoding: .utf8),
              !str.isEmpty
        else { return nil }

        return str
    }

    private static func saveKeychainString(_ value: String) {
        let data = Data(value.utf8)

        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data
        ]

        let status = SecItemAdd(addQuery as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let updateQuery: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account
            ]
            let attrs: [String: Any] = [kSecValueData as String: data]
            SecItemUpdate(updateQuery as CFDictionary, attrs as CFDictionary)
        }
    }
}

// MARK: - API Client

final class HCASendAPI {

    // MARK: - Base URL (Firebase Functions Gen 1 apiV1)

    private let baseURL = URL(string: "https://us-central1-budgetcalculator-139f1.cloudfunctions.net/apiV1")!

    // MARK: - Stable device id

    private let deviceId: String = HCASendDeviceIdentity.getOrCreateDeviceId()

    // MARK: - URLSession (short timeouts)

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 15
        return URLSession(configuration: config)
    }()

    // MARK: - Generic POST helper

    private func postJSON<T: Decodable>(
        path: String,
        body: [String: Any]
    ) async throws -> T {
        let url = baseURL.appendingPathComponent(path)

        // Always attach deviceId so bans/reports can be tied to device later
        var enriched = body
        enriched["deviceId"] = deviceId

        print("🔵 HCASendAPI POST -> \(url.absoluteString)")
        print("   Body: \(enriched)")

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.addValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: enriched, options: [])

        let (data, response) = try await session.data(for: request)

        guard let http = response as? HTTPURLResponse else {
            print("🔴 HCASendAPI invalid HTTPURLResponse")
            throw HCASendAPIError.invalidResponse
        }

        print("🟣 HCASendAPI status \(http.statusCode) for \(url.absoluteString)")

        guard (200..<300).contains(http.statusCode) else {
            if let json = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
               let msg = json["error"] as? String {
                print("🔴 Server error JSON: \(msg)")
                throw HCASendAPIError.serverMessage(msg)
            }

            if let raw = String(data: data, encoding: .utf8), !raw.isEmpty {
                print("🔴 Server error raw: \(raw)")
            }

            throw HCASendAPIError.httpError(http.statusCode)
        }

        do {
            let decoded = try JSONDecoder().decode(T.self, from: data)
            print("✅ Decoded response for \(path)")
            return decoded
        } catch {
            let raw = String(data: data, encoding: .utf8) ?? "<unreadable>"
            print("❌ Decode failed for \(path): \(error.localizedDescription)")
            print("   Raw response: \(raw)")
            throw error
        }
    }

    // MARK: - Public API

    func register(userId: String, email: String) async throws -> HCASendUser {
        let body: [String: Any] = [
            "userId": userId,
            "email": email
        ]

        let response: RegisterResponse = try await postJSON(path: "register", body: body)

        if !response.ok {
            throw HCASendAPIError.serverMessage(response.error ?? "Registration failed.")
        }

        return response.user
    }

    // LEGACY: returns only clientSecret
    func createTopupIntent(userId: String, amountCents: Int) async throws -> String {
        let body: [String: Any] = [
            "userId": userId,
            "amountCents": amountCents
        ]

        let response: AddFundsResponse = try await postJSON(path: "wallet/add-funds", body: body)

        if !response.ok {
            throw HCASendAPIError.serverMessage(response.error ?? "Unable to create top-up.")
        }

        return response.clientSecret
    }

    // REAL MONEY: returns clientSecret + paymentIntentId
    func createTopupIntentFull(userId: String, amountCents: Int) async throws -> (clientSecret: String, paymentIntentId: String) {
        let body: [String: Any] = [
            "userId": userId,
            "amountCents": amountCents
        ]

        let response: AddFundsResponse = try await postJSON(path: "wallet/add-funds", body: body)

        if !response.ok {
            throw HCASendAPIError.serverMessage(response.error ?? "Unable to create top-up.")
        }

        return (response.clientSecret, response.paymentIntentId)
    }

    // LEGACY confirm: { userId, amountCents }
    func confirmTopup(userId: String, amountCents: Int) async throws -> Int {
        let body: [String: Any] = [
            "userId": userId,
            "amountCents": amountCents
        ]

        let response: TopupResponse = try await postJSON(path: "wallet/confirm-topup", body: body)

        if !response.ok {
            throw HCASendAPIError.serverMessage(response.error ?? "Unable to confirm top-up.")
        }

        return response.balanceCents
    }

    // REAL confirm: { userId, paymentIntentId }
    func confirmTopupWithPaymentIntent(userId: String, paymentIntentId: String) async throws -> Int {
        let body: [String: Any] = [
            "userId": userId,
            "paymentIntentId": paymentIntentId
        ]

        let response: TopupResponse = try await postJSON(path: "wallet/confirm-topup", body: body)

        if !response.ok {
            throw HCASendAPIError.serverMessage(response.error ?? "Unable to confirm top-up.")
        }

        return response.balanceCents
    }

    func send(fromUserId: String, toUserId: String, amountCents: Int) async throws -> SendResponse {
        let body: [String: Any] = [
            "fromUserId": fromUserId,
            "toUserId": toUserId,
            "amountCents": amountCents
        ]

        let response: SendResponse = try await postJSON(path: "wallet/send", body: body)
        return response
    }

    func reportUser(reporterId: String, reportedId: String, reason: String) async throws -> ReportResponse {
        let body: [String: Any] = [
            "reporterId": reporterId,
            "reportedId": reportedId,
            "reason": reason
        ]

        let response: ReportResponse = try await postJSON(path: "report-user", body: body)
        return response
    }
}
