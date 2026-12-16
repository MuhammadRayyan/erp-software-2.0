import { AuthSplitLayout } from "@/components/auth-split-layout";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata = {
  title: "Forgot password · UAE Manager",
};

export default function ForgotPasswordPage() {
  return (
    <AuthSplitLayout
      eyebrow="Password recovery"
      heading="Regain access quickly and securely."
      text="We send secure, time-limited recovery links directly to your registered email."
    >
      <ForgotPasswordForm />
    </AuthSplitLayout>
  );
}
