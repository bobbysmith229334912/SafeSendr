//
//  ActivityView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/4/25.
//

import SwiftUI

struct ActivityView: View {
    @EnvironmentObject var vm: HCASendViewModel

    var body: some View {
        NavigationStack {
            List {
                if vm.transfers.isEmpty && vm.reports.isEmpty {
                    Section {
                        VStack(alignment: .center, spacing: 8) {
                            Text("No activity yet")
                                .font(.headline)
                            Text("Send money or file a report and it will show up here.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, 24)
                    }
                }

                if !vm.transfers.isEmpty {
                    Section("Transfers") {
                        ForEach(vm.transfers) { transfer in
                            TransferRow(transfer: transfer)
                        }
                    }
                }

                if !vm.reports.isEmpty {
                    Section("Reports") {
                        ForEach(vm.reports) { report in
                            ReportRow(report: report)
                        }
                    }
                }
            }
            .navigationTitle("Activity")
        }
    }
}

private struct TransferRow: View {
    let transfer: TransferRecord

    private func formattedAmount(_ cents: Int) -> String {
        let value = Double(cents) / 100.0
        return String(format: "$%.2f", value)
    }

    private var formattedDate: String {
        let formatter = DateFormatter()
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: transfer.createdAt)
    }

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text("From: \(transfer.fromUserId)")
                    .font(.subheadline)
                Text("To: \(transfer.toUserId)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            Spacer()

            VStack(alignment: .trailing, spacing: 4) {
                Text(formattedAmount(transfer.amountCents))
                    .font(.subheadline.weight(.semibold))
                Text(formattedDate)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }
}

private struct ReportRow: View {
    let report: ReportRecord

    private var formattedDate: String {
        let formatter = DateFormatter()
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: report.createdAt)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Reported: \(report.reportedId)")
                        .font(.subheadline)
                    Text("By: \(report.reporterId)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer()

                if let status = report.statusAfter {
                    Text(status.capitalized)
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            (status == "banned" ? Color.red : Color.orange)
                                .opacity(0.15)
                        )
                        .foregroundColor(status == "banned" ? .red : .orange)
                        .cornerRadius(8)
                }
            }

            Text(report.reason)
                .font(.footnote)

            HStack {
                if let count = report.reportCountAfter {
                    Text("Total reports: \(count)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(formattedDate)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }
}

#Preview {
    ActivityView()
        .environmentObject(HCASendViewModel())
}
