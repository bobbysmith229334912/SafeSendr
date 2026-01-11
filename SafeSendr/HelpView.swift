//
//  HelpView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/5/25.
//

//
//  HelpView.swift
//  HCASend
//
//  Simple in-app help screen explaining how to use HCASend.
//

import SwiftUI

struct HelpView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {

                    Text("How HCASend Works")
                        .font(.title.bold())

                    Group {
                        Text("1. Create Your HCASend ID")
                            .font(.headline)
                        Text("""
Your HCASend ID is your unique username. You’ll use it to receive money, send money, and report suspicious users.

• Pick an ID that’s easy to remember
• Share only with people you trust
""")
                    }

                    Group {
                        Text("2. Add Money to Your Wallet")
                            .font(.headline)
                        Text("""
1. Enter the amount you want to add
2. Confirm the funding method in the app
3. The funds appear in your HCASend Wallet

All wallet balances are verified on the HCASend backend. Balances cannot be edited or faked on the device.
""")
                    }

                    Group {
                        Text("3. Send Money")
                            .font(.headline)
                        Text("""
1. Enter the receiver’s HCASend ID
2. Type the amount
3. Tap **Send**

Transfers are instant between HCASend users. Always double-check the receiver’s ID before sending.
""")
                    }

                    Group {
                        Text("4. Reporting Suspicious Activity")
                            .font(.headline)
                        Text("""
If a user acts suspicious or tries to scam you:

1. Enter their HCASend ID in the app
2. Use the **Report** feature
3. Our system counts trusted reports

When enough reports are received, the account can be automatically locked to protect the community.
""")
                    }

                    Group {
                        Text("5. Staying Safe")
                            .font(.headline)
                        Text("""
• Only send money to people you know or trust
• Double-check HCASend IDs before sending
• Never share passwords, codes, or card details
• Use the report feature if something feels off
""")
                    }

                    Group {
                        Text("Need More Help?")
                            .font(.headline)
                        Text("""
If you have questions about a transfer, funding, or a report, contact:

support@safesendr.com

We aim to respond within 24 hours.
""")
                    }
                }
                .padding()
            }
            .navigationTitle("How to Use HCASend")
        }
    }
}

#Preview {
    HelpView()
}
