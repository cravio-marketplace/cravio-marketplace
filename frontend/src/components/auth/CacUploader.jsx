import { useRef, useState } from 'react';
import { FileText, Upload, X } from 'lucide-react';

const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png'];
const CAC_TYPES = [...IMAGE_TYPES, 'application/pdf'];

function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Keeps the selected evidence file in memory until vendor signup.
 * The backend uploads it with its service-role client into the private bucket,
 * so unauthenticated browsers never receive direct write access to evidence.
 */
export default function CacUploader({
    value,
    onChange,
    disabled = false,
    label = 'Upload CAC document (optional)',
    allowPdf = true,
}) {
    const inputRef = useRef(null);
    const [error, setError] = useState('');
    const acceptedTypes = allowPdf ? CAC_TYPES : IMAGE_TYPES;

    const clear = () => {
        setError('');
        onChange?.({ file: null, fileName: null, size: null, contentType: null });
        if (inputRef.current) inputRef.current.value = '';
    };

    const handleFile = (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setError('');

        if (!acceptedTypes.includes(file.type)) {
            setError(allowPdf
                ? 'Only PDF, JPG, or PNG files are accepted'
                : 'Only JPG or PNG photos are accepted');
            event.target.value = '';
            return;
        }
        if (!file.size || file.size > MAX_BYTES) {
            setError('File must be larger than 0 bytes and no larger than 5 MB');
            event.target.value = '';
            return;
        }

        onChange?.({
            file,
            fileName: file.name,
            size: file.size,
            contentType: file.type,
        });
    };

    return (
        <div>
            <input
                ref={inputRef}
                type="file"
                accept={allowPdf ? '.pdf,.jpg,.jpeg,.png' : '.jpg,.jpeg,.png'}
                className="hidden"
                onChange={handleFile}
                disabled={disabled}
            />

            {value?.file ? (
                <div className="flex items-center gap-2.5 rounded-xl border border-gray-200 bg-white p-3">
                    <FileText size={18} className="text-brand-orange-500 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-800 truncate">{value.fileName}</p>
                        {value.size && <p className="text-xs text-gray-500">{formatSize(value.size)}</p>}
                    </div>
                    <button
                        type="button"
                        onClick={clear}
                        disabled={disabled}
                        className="text-gray-400 hover:text-red-500"
                        aria-label="Remove verification document"
                    >
                        <X size={16} />
                    </button>
                </div>
            ) : (
                <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    disabled={disabled}
                    className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 bg-white px-3 py-3 text-sm text-gray-600 hover:border-brand-orange hover:text-brand-orange disabled:opacity-60"
                >
                    <Upload size={16} /> {label}
                </button>
            )}

            {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
        </div>
    );
}
