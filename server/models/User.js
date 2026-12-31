const mongoose =
require("mongoose");

const userSchema =
new mongoose.Schema({

    /** Unique, ignoring case (see the index below): it's how people find and tell each other apart. */
    username:{
        type:String,
        required:true
    },

    /** Set by a password reset: sessions signed in before it are no longer accepted. */
    passwordChangedAt:{
        type:Date,
        default:null
    },

    /** People this user blocked. Private to them: never selected unless asked for. */
    blocked:{
        type:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],
        select:false,
        default:[]
    },

    /** Nearby: checked in person by the app's admin, shown as a "Verified" badge. */
    nearbyVerified:{
        type:Boolean,
        default:false
    },

    /** Short status shown under the name, like WhatsApp's About. */
    about:{
        type:String,
        default:"",
        maxlength:140
    },

    email:{
        type:String,
        required:true,
        unique:true
    },

    /**
     * bcrypt of the *auth secret* the browser derives from the password
     * (PBKDF2). For accounts created before that split it is bcrypt of the raw
     * password, and it is upgraded transparently on the next sign-in.
     */
    password:{
        type:String,
        required:true
    },

    /**
     * Salt for the client-side auth-secret derivation. Must be readable before
     * sign-in (the browser needs it to derive the credential), which is why it
     * has its own lookup endpoint. Null means "legacy account, still sends the
     * raw password".
     */
    authSalt:{
        type:String,
        default:null,
        select:false
    },

    authIterations:{
        type:Number,
        default:null,
        select:false
    },

    authVersion:{
        type:Number,
        default:0
    },

    /**
     * False for accounts made with Google: `password` is then a random hash nobody
     * knows, and the encryption key is sealed with a passphrase instead. A
     * password reset sets it back to true.
     */
    hasPassword:{
        type:Boolean,
        default:true
    },

    /** Google's account id ("sub"), once this account has signed in with Google. No default: the index skips unset ones. */
    googleId:{
        type:String,
        select:false
    },

    /**
     * When this address was proved by an emailed code. Null on accounts created
     * before verification existed — sign-in deliberately doesn't check it, so
     * those accounts keep working.
     */
    emailVerifiedAt:{
        type:Date,
        default:null
    },

    profilePic:{
    type:String,
    default:"/images/default-avatar.png"
},

    /* ---------------------------------------------------------------
       End-to-end encryption identity.

       publicKey is public by design — other members need it to address
       messages to this user. Everything else is the user's private key
       sealed with a PBKDF2 key derived from their password, so it is
       useless to anyone (including this server) without that password.
       It is only ever returned to the owner, on login.
    ---------------------------------------------------------------- */

    publicKey:{
        type:String,
        default:null
    },

    encryptedPrivateKey:{
        type:String,
        default:null,
        // Never leaks through a stray .find() or populate().
        select:false
    },

    keySalt:{
        type:String,
        default:null,
        select:false
    },

    keyIv:{
        type:String,
        default:null,
        select:false
    },

    kdfIterations:{
        type:Number,
        default:null,
        select:false
    },

    keyAlgorithm:{
        type:String,
        default:null
    },

    cryptoVersion:{
        type:Number,
        default:0
    },

    keyCreatedAt:{
        type:Date,
        default:null
    },

    /** Firebase Cloud Messaging tokens, one per installed Android app. */
    pushTokens:{
        type:[String],
        default:[],
        select:false
    },

    /** The subset of pushTokens whose app rings natively for calls (v1.0.4+). */
    ringTokens:{
        type:[String],
        default:[],
        select:false
    },

    /** The subset that shows message notifications itself and reports delivery (v1.0.6+). */
    messageTokens:{
        type:[String],
        default:[],
        select:false
    },

    /** Browser push subscriptions (the desktop app / website), one per browser. */
    webPushSubs:{
        type:[{ endpoint:String, p256dh:String, auth:String, _id:false }],
        default:[],
        select:false
    }

});

/** Case-insensitive collation, shared by the index and every uniqueness check. */
userSchema.statics.USERNAME_COLLATION = { locale: "en", strength: 2 };

// Can't be built while duplicates exist; lib/migrations.js renames them first, then builds it.
userSchema.index({ username: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
userSchema.index({ googleId: 1 }, { unique: true, sparse: true });

module.exports =
mongoose.model(
    "User",
    userSchema
);
