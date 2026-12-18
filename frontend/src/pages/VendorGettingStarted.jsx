import { useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, Clock3, Package, Store, Wallet } from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';

const steps = [
    {
        title: 'Your vendor account',
        icon: Store,
        description: 'Your dashboard is available after Cravio approves your vendor application. Keep your business details and contact information accurate. If your application is pending, check the status shown on your account.',
        action: 'Confirm that your vendor profile is approved.',
    },
    {
        title: 'Complete your business profile',
        icon: Store,
        description: 'Open Profile and review your business name, description, phone number, pickup address, opening hours, logo and cover image. Clear information helps customers find and collect from you.',
        action: 'Add your pickup location and operating hours.',
    },
    {
        title: 'Organise your menu',
        icon: Package,
        description: 'Create categories first, then add each meal or drink with a clear name, price, photo, category and stock quantity. Check prices and options before saving.',
        action: 'Create at least one category and one menu item.',
    },
    {
        title: 'Keep availability and stock accurate',
        icon: Clock3,
        description: 'Use the Menu screen to hide sold-out items, make available items visible again and restock quantities. Update availability promptly so customers do not order items you cannot prepare.',
        action: 'Review your menu availability before opening.',
    },
    {
        title: 'Process orders carefully',
        icon: ClipboardList,
        description: 'Monitor the Orders screen. Accept an order only when you can fulfil it, update its preparation status as work progresses, and mark it completed only after the customer has collected it.',
        action: 'Check new orders regularly during operating hours.',
    },
    {
        title: 'Pickup and settlements',
        icon: Wallet,
        description: 'Cravio launches with pickup ordering. Customers collect directly from your stated pickup point. For Cash on Pickup orders, collect the order amount shown and follow the platform settlement instructions for fees due. Do not mark an order collected before handover.',
        action: 'Make sure your team understands the pickup and settlement process.',
    },
];

export default function VendorGettingStarted({ onClose }) {
    const [step, setStep] = useState(0);
    const current = steps[step];
    const Icon = current.icon;

    return (
        <div className="mx-auto max-w-3xl space-y-5">
            <button type="button" onClick={onClose} className="inline-flex items-center gap-2 text-sm font-semibold text-gray-500 hover:text-brand-orange">
                <ArrowLeft size={16} /> Back to dashboard
            </button>
            <Card className="overflow-hidden">
                <div className="bg-brand-orange-50 p-6 sm:p-8">
                    <p className="text-xs font-bold uppercase tracking-[1.6px] text-brand-orange-600">Vendor onboarding</p>
                    <h1 className="mt-2 text-2xl font-bold text-gray-900 sm:text-3xl">Get your Cravio store ready</h1>
                    <p className="mt-2 max-w-xl text-sm leading-6 text-gray-600">Follow these steps to set up your profile, publish your menu and handle pickup orders.</p>
                    <div className="mt-5 flex gap-1.5" aria-label={`Step ${step + 1} of ${steps.length}`}>
                        {steps.map((item, index) => <span key={item.title} className={`h-1.5 flex-1 rounded-full ${index <= step ? 'bg-brand-orange-500' : 'bg-white'}`} />)}
                    </div>
                    <p className="mt-2 text-xs font-semibold text-gray-500">Step {step + 1} of {steps.length}</p>
                </div>
                <div className="p-6 sm:p-8">
                    <div className="flex items-start gap-4">
                        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-orange-50 text-brand-orange-600"><Icon size={22} /></span>
                        <div>
                            <h2 className="text-xl font-bold text-gray-900">{current.title}</h2>
                            <p className="mt-3 text-sm leading-7 text-gray-600">{current.description}</p>
                            <div className="mt-5 rounded-xl border border-green-100 bg-green-50 p-4">
                                <p className="text-xs font-bold uppercase tracking-wide text-green-800">Your action</p>
                                <p className="mt-1 text-sm text-green-900">{current.action}</p>
                            </div>
                        </div>
                    </div>
                    <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
                        <Button variant="secondary" disabled={step === 0} onClick={() => setStep((value) => Math.max(0, value - 1))}>Previous</Button>
                        <div className="flex gap-2">
                            <Button variant="ghost" onClick={onClose}>Skip guide</Button>
                            {step < steps.length - 1 ? (
                                <Button onClick={() => setStep((value) => Math.min(steps.length - 1, value + 1))}>Next <ArrowRight size={15} /></Button>
                            ) : (
                                <Button onClick={onClose}><CheckCircle2 size={15} /> Finish guide</Button>
                            )}
                        </div>
                    </div>
                </div>
            </Card>
        </div>
    );
}
