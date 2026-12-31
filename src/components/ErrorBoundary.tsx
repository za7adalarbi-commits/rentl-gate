import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, isChunkError: false };

  static getDerivedStateFromError(error: Error): State {
    const msg = error?.message || '';
    const isChunkError =
      msg.includes('Failed to fetch dynamically imported module') ||
      msg.includes('Importing a module script failed') ||
      msg.includes('Loading chunk');
    return { hasError: true, isChunkError };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[TOP GUN] Runtime UI error', {
      message: error.message,
      componentStack: info.componentStack?.slice(0, 300),
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="flex min-h-screen items-center justify-center bg-[#08090d] px-4 text-zinc-100"
        >
          <div className="w-full max-w-md rounded-3xl border border-white/10 bg-[#11141b] p-8 text-center shadow-2xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#df2531]/15 text-[#df2531]">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="mt-4 font-display text-xl font-extrabold text-white">
              {this.state.isChunkError
                ? 'تم تحديث ملفات الواجهة'
                : 'حدث خطأ غير متوقع في الواجهة'}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">
              {this.state.isChunkError
                ? 'أعد تحميل الصفحة لتحميل النسخة المحدثة من المنصة.'
                : 'يمكنك إعادة تحميل الصفحة للمتابعة. جميع البيانات المحفوظة على الخادم آمنة ولم تتأثر.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#df2531] px-5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
            >
              <RotateCcw className="h-4 w-4" />
              <span>إعادة تحميل المنصة</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
