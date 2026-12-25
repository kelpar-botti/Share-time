import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { BUSY_SCOPE, connectCalendar } from "@/lib/google-freebusy";

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [Google],
  trustHost: true,
  pages: {
    signIn: "/admin/login",
  },
  callbacks: {
    async signIn({ user, account }) {
      if (!user.email || user.email !== process.env.ADMIN_EMAIL) return false;
      if (account?.provider === "google" && account.refresh_token && account.scope?.split(" ").includes(BUSY_SCOPE)) {
        await connectCalendar(account.refresh_token);
      }
      return true;
    },
  },
});
