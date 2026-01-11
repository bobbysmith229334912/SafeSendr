//
//  ProfileView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//

import SwiftUI

struct ProfileView: View {
    @EnvironmentObject var vm: HCASendViewModel

    var body: some View {
        NavigationStack {
            List {
                Section("Account") {
                    HStack {
                        Text("HCASend ID")
                        Spacer()
                        Text(vm.currentUserId)
                            .foregroundStyle(.secondary)
                    }

                    HStack {
                        Text("Email")
                        Spacer()
                        Text(vm.currentEmail)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }

                    if let user = vm.currentUser {
                        HStack {
                            Text("Status")
                            Spacer()
                            Text((user.status ?? "active").capitalized)
                                .foregroundColor(
                                    (user.status ?? "active") == "active" ? .green : .red
                                )
                        }

                        if let reports = user.reportCount {
                            HStack {
                                Text("Times reported")
                                Spacer()
                                Text("\(reports)")
                                    .foregroundStyle(.secondary)
                            }
                        }
                    } else {
                        Text("Log in on the Wallet tab to load full profile.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Debug / Dev") {
                    Button("Reset Activity (local only)") {
                        vm.transfers.removeAll()
                        vm.reports.removeAll()
                    }
                    .foregroundColor(.red)
                }
            }
            .navigationTitle("Profile")
        }
    }
}

#Preview {
    ProfileView()
        .environmentObject(HCASendViewModel())
}
