import { useCart } from '../cart/cartContext.js'
import { Link } from 'react-router-dom'
import { useState } from 'react'
import { useSession } from '../auth/context.js'
import { useWishlist } from '../wishlist/wishlistContext.js'
export default function Header() {
  const {itemCount} = useCart()
  const wishlist = useWishlist()
  const {status,user,logout,refresh} = useSession(); const [error,setError] = useState(''); const [busy,setBusy] = useState(false)
  async function signOut() {setBusy(true);setError('');try {await logout()} catch(e){setError(e.message)} finally{setBusy(false)}}
  return <header className="site-header" id="top"><Link className="brand" to="/" aria-label="DOBBY Audiophile House home"><span>DOBBY<span className="brand-subtitle">Audiophile House</span></span></Link><nav aria-label="Main navigation"><Link to="/">Collection</Link><Link to="/cart">Cart ({itemCount})</Link>{status==='authenticated'?<>{user.role === 'product_manager' && <Link to="/manager">Product manager</Link>}{user.role === 'sales_manager' && <Link to="/sales">Discounts</Link>}{user.role === 'support_agent' && <Link to="/support">Support</Link>}{wishlist?.mode === 'customer' && <Link to="/saved">Saved ({wishlist.count})</Link>}<Link to="/profile">{user.name}</Link><button onClick={signOut} disabled={busy}>Sign out</button></>:status==='loading'?<span role="status">Checking session…</span>:status==='error'?<button onClick={refresh}>Retry connection</button>:<><Link to="/login">Sign in</Link><Link to="/register">Register</Link></>}{error&&<p role="alert">{error}</p>}</nav></header>
}
