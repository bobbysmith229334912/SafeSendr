//
//  HCASendMainView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//

import SwiftUI

struct HCASendMainView: View {
    @StateObject private var session = HCASendSession()

    // Register fields
    @State private var userId: String = ""
    @State private var email: String = ""

    // Top-up
    @State private var topupAmount: String = "10.00"   // dollars

    // Send money
    @State private var sendToUserId: String = ""
    @State private var sendAmount: String = "5.00"

    // Report user
    @State private var reportUserId: String = ""
    @State private var reportReason: String = "Scam / fraud"

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(spacing: 24) {

                    // MARK: - Current User Card

                    if let user = session.currentUser {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Current User")
                                .font(.headline)

                            Text("ID: \(user.userId)")
                            if let email = user.email {
                                Text("Email: \(email)")
                            }
                            Text("Status: \(user.status ?? "unknown")")
                            Text("Reports: \(user.reportCount ?? 0)")

                            let balance = Double(user.balanceCents ?? 0) / 100.0
                            Text(String(format: "Balance: $%.2f", balance))
                                .font(.title3.bold())
                                .padding(.top, 4)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                        .background(Color(.secondarySystemBackground))
                        .cornerRadius(12)
                    } else {
                        Text("No HCASend user registered yet.")
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    // MARK: - Status Messages

                    if let msg = session.lastSuccessMessage {
                        Text(msg)
                            .foregroundColor(.green)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    if let error = session.lastErrorMessage {
                        Text(error)
                            .foregroundColor(.red)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    // MARK: - Register Section

                    GroupBox(label: Text("Register / Load User")) {
                        VStack(alignment: .leading, spacing: 12) {
                            TextField("User ID (e.g. bj334)", text: $userId)
                                .textFieldStyle(.roundedBorder)

                            TextField("Email", text: $email)
                                .keyboardType(.emailAddress)
                                .textFieldStyle(.roundedBorder)

                            Button {
                                Task {
                                    await session.register(userId: userId, email: email)
                                }
                            } label: {
                                if session.isLoading {
                                    ProgressView()
                                        .progressViewStyle(.circular)
                                } else {
                                    Text("Register / Fetch")
                                        .bold()
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .disabled(userId.isEmpty || email.isEmpty)
                        }
                    }

                    // MARK: - Top-Up Section

                    GroupBox(label: Text("Top Up Balance")) {
                        VStack(alignment: .leading, spacing: 12) {
                            TextField("Amount (USD)", text: $topupAmount)
                                .keyboardType(.decimalPad)
                                .textFieldStyle(.roundedBorder)

                            Button {
                                guard let amount = Double(topupAmount) else {
                                    session.lastErrorMessage = "Enter a valid top-up amount."
                                    return
                                }
                                Task {
                                    await session.confirmTopup(amountDollars: amount)
                                }
                            } label: {
                                if session.isLoading {
                                    ProgressView()
                                        .progressViewStyle(.circular)
                                } else {
                                    Text("Confirm Top-Up")
                                        .bold()
                                }
                            }
                            .buttonStyle(.bordered)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .disabled(session.currentUser == nil)
                        }
                    }

                    // MARK: - Send Money Section

                    GroupBox(label: Text("Send Money")) {
                        VStack(alignment: .leading, spacing: 12) {
                            TextField("Recipient User ID", text: $sendToUserId)
                                .textFieldStyle(.roundedBorder)

                            TextField("Amount (USD)", text: $sendAmount)
                                .keyboardType(.decimalPad)
                                .textFieldStyle(.roundedBorder)

                            Button {
                                guard let amount = Double(sendAmount) else {
                                    session.lastErrorMessage = "Enter a valid send amount."
                                    return
                                }
                                Task {
                                    await session.send(
                                        toUserId: sendToUserId,
                                        amountDollars: amount
                                    )
                                }
                            } label: {
                                if session.isLoading {
                                    ProgressView()
                                        .progressViewStyle(.circular)
                                } else {
                                    Text("Send")
                                        .bold()
                                }
                            }
                            .buttonStyle(.bordered)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .disabled(session.currentUser == nil || sendToUserId.isEmpty)
                        }
                    }

                    // MARK: - Report User Section

                    GroupBox(label: Text("Report User")) {
                        VStack(alignment: .leading, spacing: 12) {
                            TextField("Reported User ID", text: $reportUserId)
                                .textFieldStyle(.roundedBorder)

                            TextField("Reason", text: $reportReason)
                                .textFieldStyle(.roundedBorder)

                            Button {
                                Task {
                                    await session.reportUser(
                                        reportedId: reportUserId,
                                        reason: reportReason
                                    )
                                }
                            } label: {
                                if session.isLoading {
                                    ProgressView()
                                        .progressViewStyle(.circular)
                                } else {
                                    Text("Submit Report")
                                        .bold()
                                }
                            }
                            .buttonStyle(.bordered)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .disabled(session.currentUser == nil || reportUserId.isEmpty)
                        }
                    }

                }
                .padding()
            }
            .navigationTitle("HCASend Live")
        }
    }
}

#Preview {
    HCASendMainView()
}
