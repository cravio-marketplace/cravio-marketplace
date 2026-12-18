import { Link } from 'react-router-dom';
import { ArrowLeft, SearchX } from 'lucide-react';

export default function NotFound() {
    return (
        <main className="grid min-h-screen place-items-center bg-[#fffdfb] px-5 text-center">
            <section className="max-w-md">
                <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-brand-orange-50 text-brand-orange-600"><SearchX size={28} /></span>
                <p className="mt-6 text-xs font-bold uppercase tracking-[1.6px] text-brand-orange-600">404 · Page not found</p>
                <h1 className="mt-2 text-3xl font-bold text-gray-900">This page doesn't exist.</h1>
                <p className="mt-3 text-sm leading-6 text-gray-500">The link may be outdated, or the page may have moved. Return to your vendor dashboard and continue from there.</p>
                <Link to="/dashboard" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-brand-orange-500 px-5 py-3 text-sm font-semibold text-white"><ArrowLeft size={16} /> Back to dashboard</Link>
            </section>
        </main>
    );
}
