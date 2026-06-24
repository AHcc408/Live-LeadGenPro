import { useState, useMemo, useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

interface Lead {
  id: string;
  name: string;
  address: string;
  phone: string;
  instagram: string;
  mapsUrl: string;
  lastUpdated: string;
  status: 'deal' | 'wait' | 'not deal';
  isPhoneValid?: boolean;
  isInstagramValid?: boolean;
}

export default function App() {
  const [category, setCategory] = useState('Cafes');
  const [customCategory, setCustomCategory] = useState('');
  const [location, setLocation] = useState('Bangalore, Karnataka');
  const [targetCount, setTargetCount] = useState([50]);
  
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [leads, setLeads] = useState<Lead[]>(() => {
    try { return JSON.parse(localStorage.getItem('currentLeads') || '[]'); } catch { return []; }
  });

  useEffect(() => {
    localStorage.setItem('currentLeads', JSON.stringify(leads));
  }, [leads]);

  
  // History tracking for exclusions across sessions
  const [excludeHistory, setExcludeHistory] = useState(true);
  const [leadHistory, setLeadHistory] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('leadHistory') || '[]'); } catch { return []; }
  });

  const addToHistory = (names: string[]) => {
    setLeadHistory(prev => {
      const updated = Array.from(new Set([...prev, ...names]));
      localStorage.setItem('leadHistory', JSON.stringify(updated));
      return updated;
    });
  };

  const clearHistory = () => {
    setLeadHistory([]);
    localStorage.removeItem('leadHistory');
  };

  const [contactedHistory, setContactedHistory] = useState<{id: string, name: string, status: string, timestamp: string}[]>(() => {
    try { return JSON.parse(localStorage.getItem('contactedHistory') || '[]'); } catch { return []; }
  });

  useEffect(() => {
    localStorage.setItem('contactedHistory', JSON.stringify(contactedHistory));
  }, [contactedHistory]);
  
  // Filtering & Sorting
  const [searchTerm, setSearchTerm] = useState('');
  const [sortConfig, setSortConfig] = useState<{ key: keyof Lead; direction: 'asc' | 'desc' } | null>(null);

  const activeCategory = category === 'Custom' ? customCategory : category;

  const handleGenerate = async (isAppend = false) => {
    if (!activeCategory || !location) return;
    
    setIsGenerating(true);
    if (!isAppend) {
      setLeads([]);
    }
    setError(null);
    
    let currentLeads: Lead[] = isAppend ? [...leads] : [];
    const initialCount = currentLeads.length;
    setProgress({ current: initialCount, total: initialCount + targetCount[0] });
    
    const BATCH_SIZE = 25; // Safe batch size that minimizes API calls without overloading tokens
    let remaining = targetCount[0];
    
    try {
        while (remaining > 0) {
            const countToRequest = Math.min(remaining, BATCH_SIZE);
            let excludeNames = currentLeads.map(l => l.name);
            
            if (excludeHistory) {
                excludeNames = Array.from(new Set([...excludeNames, ...leadHistory]));
            }
            
            const reqBody = {
                category: activeCategory,
                location: location,
                count: countToRequest,
                exclude: excludeNames.slice(-2000) // increase exclusion limit to handle more robust history
            };
            
            const res = await fetch('/api/leads', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(reqBody)
            });
            
            if (!res.ok) {
                let errorData: any = {};
                const contentType = res.headers.get("content-type");
                if (contentType && contentType.includes("application/json")) {
                    errorData = await res.json().catch(() => ({}));
                } else {
                    const textData = await res.text().catch(() => "");
                    console.error("Non-JSON error response text:", textData.substring(0, 200));
                }
                console.error("API error status:", res.status, errorData);
                
                if (res.status === 429 || res.status === 502 || res.status === 503) {
                    const waitTime = errorData.waitTime || (res.status === 429 ? 60000 : 10000);
                    setError(errorData.error || `${res.status} error. Waiting ${Math.ceil(waitTime/1000)}s to auto-retry...`);
                    await new Promise(r => setTimeout(r, waitTime));
                    setError(null);
                    continue; // retry the same batch
                }

                setError(errorData.error || `Server error: ${res.status}`);
                break;
            }
            
            let data: any;
            try {
                const contentType = res.headers.get("content-type");
                if (contentType && contentType.includes("application/json")) {
                    data = await res.json();
                } else {
                    const textData = await res.text();
                    console.error("API returned non-JSON response:", textData.substring(0, 200));
                    throw new Error("Response is not JSON");
                }
            } catch (jsonErr: any) {
                console.error("Failed to parse API response as JSON.", jsonErr);
                setError("Received invalid data from the server. This can happen with very complex queries or temporary gateway issues. Please try again.");
                break;
            }
            
            if (!data.leads || data.leads.length === 0) {
                 // No more leads found by LLM
                 break;
            }
            
            const newData = data.leads.map((l: any) => ({
                ...l,
                id: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
                lastUpdated: new Date().toISOString(),
                status: 'wait'
            }));
            
            const newNames = newData.map((l: any) => l.name);
            addToHistory(newNames);
            
            currentLeads = [...currentLeads, ...newData];
            setLeads([...currentLeads]); // update state to show progressively
            setProgress({ current: currentLeads.length, total: initialCount + targetCount[0] });
            remaining -= data.leads.length;
            
            // If the model returned noticeably fewer than requested, we might have exhausted the domain
            if (data.leads.length < countToRequest / 2) {
                break;
            }
            
            // Sleep longer to avoid the 15 RPM free tier rate limit
            await new Promise(r => setTimeout(r, 2000));
        }
    } catch (err) {
        console.error("Error generating leads", err);
    } finally {
        setIsGenerating(false);
    }
  };

  const requestSort = (key: keyof Lead) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const filteredAndSortedLeads = useMemo(() => {
    let result = [...leads];
    
    if (searchTerm) {
      const lowerSearch = searchTerm.toLowerCase();
      result = result.filter(lead => 
        lead.name.toLowerCase().includes(lowerSearch) ||
        lead.address.toLowerCase().includes(lowerSearch) ||
        (lead.instagram && lead.instagram.toLowerCase().includes(lowerSearch))
      );
    }
    
    if (sortConfig !== null) {
      result.sort((a, b) => {
        const aValue = a[sortConfig.key] || "";
        const bValue = b[sortConfig.key] || "";
        if (aValue < bValue) return sortConfig.direction === 'asc' ? -1 : 1;
        if (aValue > bValue) return sortConfig.direction === 'asc' ? 1 : -1;
        return 0;
      });
    }
    
    return result;
  }, [leads, searchTerm, sortConfig]);

  const updateLeadStatus = (id: string, newStatus: 'deal' | 'wait' | 'not deal') => {
    setLeads(prevLeads => {
      const updated = prevLeads.map(lead => lead.id === id ? { ...lead, status: newStatus } : lead);
      if (newStatus === 'deal' || newStatus === 'not deal') {
        const lead = updated.find(l => l.id === id);
        if (lead) {
          setContactedHistory(prev => {
            const date = new Date().toISOString();
            return [{ id, name: lead.name, status: newStatus, timestamp: date }, ...prev.filter(h => h.id !== id)];
          });
        }
      }
      return updated;
    });
  };

  const exportCSV = () => {
    if (leads.length === 0) return;
    const headers = ['Name', 'Address', 'Phone', 'Instagram', 'Maps URL', 'Status', 'Last Updated'];
    const csvContent = [
      headers.join(','),
      ...leads.map(lead => [
        `"${lead.name.replace(/"/g, '""')}"`,
        `"${lead.address.replace(/"/g, '""')}"`,
        `"${(lead.phone || '').replace(/"/g, '""')}"`,
        `"${(lead.instagram || '').replace(/"/g, '""')}"`,
        `"${(lead.mapsUrl || '').replace(/"/g, '""')}"`,
        `"${lead.status}"`,
        `"${new Date(lead.lastUpdated).toLocaleString()}"`
      ].join(','))
    ].join('\n');
    
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.setAttribute('download', 'leads.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex min-h-screen overflow-hidden bg-[#F9F7F2] font-sans text-[#1A1A1A] flex-col md:flex-row">
      {/* Sidebar Configuration */}
      <aside className="flex w-full md:w-80 lg:w-[360px] flex-col border-r border-[#1A1A1A] p-8 shrink-0 overflow-y-auto bg-transparent">
        <div className="mb-12">
          <h1 className="font-serif text-4xl italic leading-tight tracking-tight text-[#1A1A1A]">
            India<br/>Lead<br/>Engine
          </h1>
          <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.2em] opacity-40">AI-powered B2B Generation v.04</p>
        </div>

        <div className="space-y-8 flex-1 flex flex-col">
          <div className="space-y-3">
            <span className="block text-[11px] font-bold uppercase tracking-widest text-[#D97706]">01. Industry Niche</span>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="category" className="w-full border-b border-[#1A1A1A] border-t-0 border-l-0 border-r-0 rounded-none bg-transparent py-2 text-sm focus:ring-0 focus:outline-none px-0 shadow-none">
                <SelectValue placeholder="Select a category" />
              </SelectTrigger>
              <SelectContent className="rounded-none border-[#1A1A1A]">
                <SelectItem value="Cafes">Cafes</SelectItem>
                <SelectItem value="Restaurants">Restaurants</SelectItem>
                <SelectItem value="Clothing Brands">Luxury Clothing Brands</SelectItem>
                <SelectItem value="Marketing Agencies">Marketing Agencies</SelectItem>
                <SelectItem value="Real Estate Brokers">Real Estate Brokers</SelectItem>
                <SelectItem value="Gyms & Fitness Centers">Wellness & Spas</SelectItem>
                <SelectItem value="Custom">Other (Custom)</SelectItem>
              </SelectContent>
            </Select>
            {category === 'Custom' && (
              <Input 
                className="mt-2 border-b border-[#1A1A1A] border-t-0 border-l-0 border-r-0 rounded-none bg-transparent shadow-none px-0" 
                placeholder="e.g. Graphic Design Studios" 
                value={customCategory} 
                onChange={(e) => setCustomCategory(e.target.value)} 
              />
            )}
          </div>

          <div className="space-y-3">
            <span className="block text-[11px] font-bold uppercase tracking-widest text-[#D97706]">02. Territory</span>
            <Input 
              id="location" 
              className="w-full border-b border-[#1A1A1A] border-t-0 border-l-0 border-r-0 rounded-none bg-transparent py-2 text-sm focus:ring-0 focus:outline-none px-0 shadow-none" 
              placeholder="e.g. Andheri West, Mumbai" 
              value={location} 
              onChange={(e) => setLocation(e.target.value)} 
            />
          </div>

          <div className="space-y-4">
            <span className="block text-[11px] font-bold uppercase tracking-widest text-[#D97706]">03. Batch Size</span>
            <div className="flex justify-between text-2xl font-serif italic">
              {[10, 25, 50, 100].map((num) => (
                <button 
                  key={num}
                  onClick={() => setTargetCount([num])}
                  className={targetCount[0] === num ? "underline underline-offset-8" : "opacity-30 hover:opacity-100 transition-opacity"}
                >
                  {num}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            <span className="block text-[11px] font-bold uppercase tracking-widest text-[#D97706]">04. Exclusions</span>
            <div className="flex items-center justify-between text-[11px]">
               <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={excludeHistory} onChange={e => setExcludeHistory(e.target.checked)} className="accent-[#D97706]"/>
                  <span className="font-serif italic text-[#1A1A1A] opacity-80 text-sm">Strictly Unique (Exclude Past)</span>
               </label>
               {leadHistory.length > 0 && (
                 <button onClick={clearHistory} className="uppercase tracking-widest opacity-50 hover:text-red-600 hover:opacity-100 transition-colors">
                   Clear History ({leadHistory.length})
                 </button>
               )}
            </div>
          </div>

          <div className="mt-auto pt-8 flex flex-col gap-2">
            <button 
              className="w-full bg-[#1A1A1A] py-4 text-[10px] font-bold uppercase tracking-[0.3em] text-white shadow-xl transition-opacity hover:opacity-90 disabled:opacity-50" 
              onClick={() => handleGenerate(false)}
              disabled={isGenerating || !activeCategory || !location}
            >
              {isGenerating ? "Generating Index..." : "Generate Lead Index"}
            </button>
            {leads.length > 0 && (
              <button 
                className="w-full border border-[#1A1A1A] py-3 text-[10px] font-bold uppercase tracking-[0.3em] text-[#1A1A1A] hover:bg-[#F0EEE8] transition-colors disabled:opacity-50" 
                onClick={() => handleGenerate(true)}
                disabled={isGenerating || !activeCategory || !location}
              >
                Fetch More (Exclude Existing)
              </button>
            )}
          </div>

          {isGenerating && (
            <div className="mt-4 p-4 border border-[#1A1A1A] bg-[#F0EEE8] text-sm">
               <div className="flex justify-between mb-2 font-mono text-[10px] uppercase tracking-widest">
                  <span>Mining data...</span>
                  <span>{progress.current} / {progress.total}</span>
               </div>
               <div className="w-full bg-[#1A1A1A]/10 h-1">
                  <div className="bg-[#D97706] h-1 transition-all duration-300" style={{ width: `${Math.min(100, (progress.current / progress.total) * 100)}%` }}></div>
               </div>
            </div>
          )}

          {error && (
            <div className="mt-4 p-4 border border-red-900/40 bg-[#FFF5F5] text-red-900 text-xs">
               <span className="font-mono font-bold block mb-1 uppercase tracking-widest text-[10px]">Error</span>
               {error}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content / Table */}
      <main className="flex flex-1 flex-col relative w-full h-screen overflow-hidden">
        <header className="flex items-center justify-between border-b border-[#1A1A1A] px-10 py-6 bg-transparent shrink-0">
          <div className="flex gap-12">
            <div>
              <p className="text-[10px] uppercase tracking-widest opacity-50">Current Scope</p>
              <p className="font-serif text-lg italic">{location || 'None'}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-widest opacity-50">Active Batch</p>
              <p className="font-serif text-lg italic">{leads.length} Validated Leads</p>
            </div>
          </div>
          <div className="flex items-center gap-6">
             <div className="relative w-48 hidden sm:block">
               <Input 
                 placeholder="Filter index..." 
                 className="w-full border-b border-[#1A1A1A] border-t-0 border-l-0 border-r-0 rounded-none bg-transparent py-1 text-sm focus:ring-0 focus:outline-none px-0 shadow-none font-serif italic" 
                 value={searchTerm}
                 onChange={(e) => setSearchTerm(e.target.value)}
               />
             </div>
             
             <Dialog>
               <DialogTrigger className="flex h-10 px-4 text-xs font-bold items-center justify-center border border-[#1A1A1A] hover:bg-[#1A1A1A] hover:text-white transition-colors uppercase tracking-widest">
                   History
               </DialogTrigger>
               <DialogContent className="max-w-xl max-h-[80vh] overflow-hidden flex flex-col p-0 font-sans border-[#1A1A1A] rounded-none">
                 <DialogHeader className="p-6 border-b border-[#1A1A1A] shrink-0">
                   <DialogTitle className="font-serif italic text-2xl font-normal">Contact History</DialogTitle>
                 </DialogHeader>
                 <div className="overflow-y-auto p-6 flex-1">
                   {contactedHistory.length === 0 ? (
                     <p className="text-sm opacity-50 italic font-serif">No contacted businesses yet. Mark a lead as DEAL or NOT DEAL.</p>
                   ) : (
                     <table className="w-full text-left border-collapse">
                       <thead>
                         <tr>
                           <th className="pb-3 text-[10px] uppercase tracking-widest opacity-50 font-normal">Business</th>
                           <th className="pb-3 text-[10px] uppercase tracking-widest opacity-50 font-normal">Status</th>
                           <th className="pb-3 text-[10px] uppercase tracking-widest opacity-50 font-normal text-right">Date</th>
                         </tr>
                       </thead>
                       <tbody>
                         {contactedHistory.map((item, i) => (
                           <tr key={`${item.id}-${i}`} className="border-t border-[#1A1A1A]/10">
                             <td className="py-4 font-serif italic">{item.name}</td>
                             <td className="py-4">
                               <span className={`text-[10px] uppercase font-bold tracking-widest px-2 py-1 ${
                                 item.status === 'deal' ? 'bg-[#D97706] text-white' : 'bg-[#1A1A1A] text-white'
                               }`}>
                                 {item.status}
                               </span>
                             </td>
                             <td className="py-4 text-right text-xs opacity-70">
                               {new Date(item.timestamp).toLocaleDateString()} {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                             </td>
                           </tr>
                         ))}
                       </tbody>
                     </table>
                   )}
                 </div>
               </DialogContent>
             </Dialog>

             <button onClick={exportCSV} disabled={leads.length === 0} className="flex h-10 w-10 items-center justify-center border border-[#1A1A1A] hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-[#1A1A1A]">
               ↓
             </button>
          </div>
        </header>
        
        <section className="flex-1 p-10 overflow-auto">
          {leads.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-[#1A1A1A] opacity-30 p-8">
              <span className="text-[10vw] font-serif italic mb-4 leading-none">IN</span>
              <p className="text-[10px] uppercase tracking-widest text-center mt-1">Awaiting Generation Instructions</p>
            </div>
          ) : (
            <div className="w-full">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-[#1A1A1A] text-[10px] font-bold uppercase tracking-widest text-[#D97706]">
                    <th className="pb-4 font-bold cursor-pointer select-none" onClick={() => requestSort('name')}>
                      Name & Status {sortConfig?.key === 'name' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                    </th>
                    <th className="pb-4 font-bold cursor-pointer select-none">
                      Geographic Key {sortConfig?.key === 'address' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                    </th>
                    <th className="pb-4 font-bold cursor-pointer select-none">
                      Contact Details
                    </th>
                    <th className="pb-4 font-bold cursor-pointer select-none">
                      Social Identity
                    </th>
                    <th className="pb-4 font-bold text-right">Maps</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {filteredAndSortedLeads.map((lead, index) => (
                    <tr key={index} className="border-b border-[#1A1A1A]/10 hover:bg-[#F0EEE8] transition-colors group relative">
                      <td className="py-5 font-serif text-xl italic text-[#1A1A1A] min-w-[240px]">
                        <div className="mb-2">{lead.name}</div>
                        <div className="flex items-center gap-3">
                           <select 
                             value={lead.status} 
                             onChange={(e) => updateLeadStatus(lead.id, e.target.value as any)}
                             className={`text-[10px] uppercase font-bold tracking-widest border border-[#1A1A1A] py-1 px-2 focus:outline-none cursor-pointer ${
                               lead.status === 'deal' ? 'bg-[#D97706] text-white border-[#D97706]' : 
                               lead.status === 'not deal' ? 'bg-[#1A1A1A] text-white' : 
                               'bg-transparent text-[#1A1A1A]'
                             }`}
                           >
                             <option value="wait" className="bg-white text-black">WAIT</option>
                             <option value="deal" className="bg-white text-black">DEAL</option>
                             <option value="not deal" className="bg-white text-black">NOT DEAL</option>
                           </select>
                           <span className="text-[10px] uppercase tracking-widest opacity-40 font-sans not-italic">
                             Refreshed: {new Date(lead.lastUpdated).toLocaleTimeString()}
                           </span>
                        </div>
                      </td>
                      <td className="py-5 text-[#1A1A1A] opacity-80">
                         <div className="flex items-start gap-1.5 line-clamp-2 pr-4">
                           <span title={lead.address}>{lead.address}</span>
                         </div>
                      </td>
                      <td className="py-5 font-mono text-xs">
                        {lead.phone && lead.phone.toLowerCase() !== 'not found' ? (
                          <div className="flex flex-col gap-1">
                            <span className={lead.isPhoneValid === false ? "text-red-600 line-through opacity-70" : "text-gray-600"}>
                              {lead.phone}
                            </span>
                            {lead.isPhoneValid === false && (
                              <span className="text-[9px] uppercase tracking-wider text-red-600 font-bold">
                                Invalid Format
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-gray-400 italic">Unlisted</span>
                        )}
                      </td>
                      <td className="py-5">
                        {lead.instagram && lead.instagram.toLowerCase() !== 'not found' ? (
                          <div className="flex flex-col gap-1 items-start">
                            <a 
                              href={lead.instagram.startsWith('http') ? lead.instagram : `https://instagram.com/${lead.instagram.replace(/^@/, '')}`} 
                              target="_blank" 
                              rel="noreferrer" 
                              className={`inline-flex items-center gap-1.5 px-2 py-1 text-[10px] font-medium tracking-wide transition-colors border ${lead.isInstagramValid === false ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100 line-through opacity-70' : 'bg-pink-50 text-pink-700 border-pink-200 hover:bg-pink-100 hover:text-pink-800'}`}
                            >
                              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path fillRule="evenodd" d="M12.315 2c2.43 0 2.784.013 3.808.06 1.064.049 1.791.218 2.427.465a4.902 4.902 0 011.772 1.153 4.902 4.902 0 011.153 1.772c.247.636.416 1.363.465 2.427.048 1.067.06 1.407.06 4.123v.08c0 2.643-.012 2.987-.06 4.043-.049 1.064-.218 1.791-.465 2.427a4.902 4.902 0 01-1.153 1.772 4.902 4.902 0 01-1.772 1.153c-.636.247-1.363.416-2.427.465-1.067.048-1.407.06-4.123.06h-.08c-2.643 0-2.987-.012-4.043-.06-1.064-.049-1.791-.218-2.427-.465a4.902 4.902 0 01-1.772-1.153 4.902 4.902 0 01-1.153-1.772c-.247-.636-.416-1.363-.465-2.427-.047-1.024-.06-1.379-.06-3.808v-.63c0-2.43.013-2.784.06-3.808.049-1.064.218-1.791.465-2.427a4.902 4.902 0 011.153-1.772A4.902 4.902 0 015.45 2.525c.636-.247 1.363-.416 2.427-.465C8.901 2.013 9.256 2 11.685 2h.63zm-.081 1.802h-.468c-2.456 0-2.784.011-3.807.058-.975.045-1.504.207-1.857.344-.467.182-.8.398-1.15.748-.35.35-.566.683-.748 1.15-.137.353-.3.882-.344 1.857-.047 1.023-.058 1.351-.058 3.807v.468c0 2.456.011 2.784.058 3.807.045.975.207 1.504.344 1.857.182.466.399.8.748 1.15.35.35.683.566 1.15.748.353.137.882.3 1.857.344 1.054.048 1.37.058 4.041.058h.08c2.597 0 2.917-.01 3.96-.058.976-.045 1.505-.207 1.858-.344.466-.182.8-.398 1.15-.748.35-.35.566-.683.748-1.15.137-.353.3-.882.344-1.857.048-1.055.058-1.37.058-4.041v-.08c0-2.597-.01-2.917-.058-3.96-.045-.976-.207-1.505-.344-1.858a3.097 3.097 0 00-.748-1.15 3.098 3.098 0 00-1.15-.748c-.353-.137-.882-.3-1.857-.344-1.023-.047-1.351-.058-3.807-.058zM12 6.865a5.135 5.135 0 110 10.27 5.135 5.135 0 010-10.27zm0 1.802a3.333 3.333 0 100 6.666 3.333 3.333 0 000-6.666zm5.338-3.205a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z" clipRule="evenodd" />
                              </svg>
                              {lead.instagram.startsWith('http') 
                                ? `@${lead.instagram.replace(/https?:\/\/(www\.)?instagram\.com\//i, '').split('/')[0].replace(/\?.*/, '')}`
                                : (lead.instagram.startsWith('@') ? lead.instagram : `@${lead.instagram}`)}
                            </a>
                            {lead.isInstagramValid === false && (
                              <span className="text-[9px] uppercase tracking-wider text-red-600 font-bold">
                                Invalid Handle
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-gray-400 italic text-xs">Unlisted</span>
                        )}
                      </td>
                      <td className="py-5 text-right">
                        {lead.mapsUrl && lead.mapsUrl.toLowerCase() !== 'not found' && !lead.mapsUrl.includes('maps.app.goo.gl') ? (
                          <a href={lead.mapsUrl.startsWith('http') ? lead.mapsUrl : `https://${lead.mapsUrl}`} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4 hover:text-[#D97706] transition-colors">
                            Google Maps ↗
                          </a>
                        ) : (
                          <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(lead.name + ' ' + (lead.address || ''))}`} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4 hover:text-[#D97706] transition-colors">
                            Search Maps ↗
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredAndSortedLeads.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-[10px] uppercase tracking-widest opacity-50">
                        No matching leads found for your search.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ASYMMETRIC DECORATIVE ELEMENT */}
        <div className="absolute -bottom-20 -right-20 flex h-64 w-64 items-center justify-center rounded-full border border-[#1A1A1A] opacity-5 pointer-events-none">
          <span className="text-[8vw] font-serif italic">IN</span>
        </div>
      </main>
    </div>
  );
}
