import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * メールのリンクの着地ページ。
 * メールのスキャナはリンクを開くだけで押さないので、確定はボタンの POST に分けている
 */
export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const { token = '', error } = await searchParams;
  const wrongPassword = error === 'password';

  return (
    <div className="flex items-center justify-center min-h-screen bg-background">
      <Card className="mx-auto max-w-md">
        <CardHeader>
          <CardTitle className="text-title text-center">メールアドレスの確認</CardTitle>
          <CardDescription className="text-center">
            ご自身で登録した場合だけ、登録したときのパスワードを入れてください
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form method="post" action="/api/auth/verify-email" className="grid gap-4">
            <input type="hidden" name="token" value={token} />
            <div className="grid gap-2">
              <Label htmlFor="password">パスワード</Label>
              <Input
                id="password"
                type="password"
                name="password"
                autoComplete="current-password"
                maxLength={128}
                required
                aria-invalid={wrongPassword || undefined}
                aria-describedby={wrongPassword ? 'password-error' : undefined}
              />
            </div>
            {wrongPassword && (
              <div id="password-error" role="alert" className="grid gap-2 text-sm text-destructive">
                <p>登録したときのパスワードと違います。</p>
                <p>登録した覚えがない場合は、何もしなくて大丈夫です。</p>
                <p>
                  分からないときは、Google
                  でログインするか、登録から7日たったあとに登録し直してください。
                </p>
              </div>
            )}
            <Button type="submit" className="w-full">
              メールアドレスを確認する
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
