//
//  AboutHCASendView.swift
//  HCASend
//
//  Created by Bobby Smith on 12/5/25.
//

//
//  AboutHCASendView.swift
//  HCASend
//
//  Explains what HCASend is and why to use it over other apps.
//

import SwiftUI

struct AboutHCASendView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {

                    Text("About HCASend")
                        .font(.title.bold())

                    Text("""
HCASend is a lightweight, safety-first money transfer app.

The goal is simple: make it easy to send money to people you trust, while adding extra protection against scams, fake balances, and suspicious accounts.
""")

                    Group {
                        Text("How HCASend Protects You")
                            .font(.headline)
                        Text("""
• Backend-verified wallet balances
  Balances are stored and verified on the HCASend server, not just on the phone. That means they cannot be manually edited or faked.

• Community-powered reports
  Users can report suspicious accounts. Multiple trusted reports can automatically lock an account to protect everyone.

• No card data stored in the app
  Card funding is processed through a secure payment provider. HCASend does not store card numbers.

• Simple, focused design
  No public feed, no comments, no distractions. Just sending money and staying safe.
""")
                    }

                    Group {
                        Text("Why Use HCASend Instead of Other Apps?")
                            .font(.headline)
                        Text("""
Most money apps focus on speed and social features. HCASend focuses on **safety + simplicity**.

• Extra safety layer:
  Community reports + account locking for suspicious users.

• Clean verification:
  Balances are always checked on the backend, not just on the device.

• Lightweight:
  Fast to open, quick to send, no social noise.

If you want a simple, focused, safety-first wallet, HCASend is built for you.
""")
                    }

                    Group {
                        Text("Who Is HCASend For?")
                            .font(.headline)
                        Text("""
• Friends and family sending each other money
• Small communities that want safer transfers
• Creators who want a simple way to get paid
""")
                    }

                    Group {
                        Text("Support & Feedback")
                            .font(.headline)
                        Text("""
If you find a bug, see suspicious behavior, or have ideas to make HCASend better:

Email: support@safesendr.com

User feedback directly shapes future updates.
""")
                    }
                }
                .padding()
            }
            .navigationTitle("About HCASend")
        }
    }
}

#Preview {
    AboutHCASendView()
}
