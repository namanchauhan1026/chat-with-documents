import { AccountForm } from './account-form';

export default function HomePage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-12 lg:max-w-6xl">
      <h1 className="text-4xl font-semibold tracking-tight">Chat with your documents</h1>
      <AccountForm />
    </main>
  );
}
